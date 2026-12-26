import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AdvisoriesSection } from '~/components/AdvisoriesSection';
import { ForecastSection } from '~/components/ForecastSection';
import { HeaderBar } from '~/components/HeaderBar';
import { RadarPanel } from '~/components/RadarPanel';
import { RawReportsSection } from '~/components/RawReportsSection';
import { StatusBanner } from '~/components/StatusBanner';
import { TopMetricsGrid } from '~/components/TopMetricsGrid';
import { WindsAloftSection } from '~/components/WindsAloftSection';
import { HOME_AIRPORT, type AirportEntry } from '~/config/station';
import { useBurnIn } from '~/hooks/useBurnIn';
import { useClientWeather } from '~/hooks/useClientWeather';
import {
  buildAirportIndex,
  hasFullMetarObs,
  isHomeAirport,
  mergeMetarObservationsByKey,
  resolveActiveMetar,
} from '~/lib/airportSearch';
import { getMockWeather } from '~/lib/mock';
import { fresh } from '~/lib/time';
import { getWeatherSnapshot } from '~/server/weather.functions';
import type { CacheEntry, MetarObservation, WeatherCache } from '~/types/weather';

const RADAR_EXPAND_TIMEOUT_MS = 5 * 60 * 1000;
const WEATHER_POLL_INTERVAL_MS = 30 * 1000;
const WORKER_WEATHER_TTL_MS = 5 * 60 * 1000;
const WORKER_WEATHER_JITTER_MIN_MS = 1_000;
const WORKER_WEATHER_JITTER_RANGE_MS = 20_000;
const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '');
const WEATHER_URL = (import.meta.env.VITE_WEATHER_URL || '').trim();
const WEATHER_FETCH_URL = WEATHER_URL || (API_BASE ? `${API_BASE}/api/weather` : '');
const METAR_CONUS_URL =
  (import.meta.env.VITE_METAR_CONUS_URL || '').trim() ||
  (API_BASE ? `${API_BASE}/api/metars-conus` : '/api/metars-conus');
const AIRPORTS_INDEX_URL =
  (import.meta.env.VITE_AIRPORTS_INDEX_URL || '').trim() ||
  (API_BASE ? `${API_BASE}/api/airports-index` : '/api/airports-index');
const METAR_DETAIL_URL =
  (import.meta.env.VITE_METAR_DETAIL_URL || '').trim() ||
  (API_BASE ? `${API_BASE}/api/metar` : '/api/metar');
const TAF_DETAIL_URL =
  (import.meta.env.VITE_TAF_DETAIL_URL || '').trim() ||
  (API_BASE ? `${API_BASE}/api/taf` : '/api/taf');
const TAF_CACHE_TTL_MS = 10 * 60 * 1000;
const VALID_ICAO_RE = /^[A-Z0-9]{4}$/;

interface RemoteMetarCache {
  icaoId: string;
  data: MetarObservation[];
  fetched: number;
  error?: string;
}

interface RemoteTafEntry {
  icaoId: string;
  text: string;
  fetched: number;
  distanceNm?: number | null;
  isBorrowed?: boolean;
  error?: string;
}

function mergeCacheEntry<T>(
  prev: CacheEntry<T> | undefined,
  incoming: CacheEntry<T> | undefined
): CacheEntry<T> | undefined {
  if (!incoming) return prev;
  if (incoming.data !== undefined) return incoming;
  if (prev && prev.data !== undefined) {
    return { ...prev, error: incoming.error };
  }
  return incoming;
}

export function mergeServerWeatherCache(prev: WeatherCache, incoming: WeatherCache): WeatherCache {
  return {
    ...prev,
    metar: mergeCacheEntry(prev.metar, incoming.metar),
    taf: mergeCacheEntry(prev.taf, incoming.taf),
    sigmet: mergeCacheEntry(prev.sigmet, incoming.sigmet),
    airmet: mergeCacheEntry(prev.airmet, incoming.airmet),
    tfr: mergeCacheEntry(prev.tfr, incoming.tfr),
  };
}

function getNextWeatherDelayMs(cache?: WeatherCache): number {
  if (!WEATHER_FETCH_URL) return WEATHER_POLL_INTERVAL_MS;

  const entries = [cache?.metar, cache?.taf, cache?.sigmet, cache?.airmet, cache?.tfr];
  let latestFetchedSec = 0;
  for (const entry of entries) {
    if (entry && typeof entry.fetched === 'number' && entry.fetched > latestFetchedSec) {
      latestFetchedSec = entry.fetched;
    }
  }

  if (latestFetchedSec <= 0) {
    return WEATHER_POLL_INTERVAL_MS + Math.random() * 5_000;
  }

  const ageMs = Math.max(0, Date.now() - latestFetchedSec * 1000);
  const remainingMs = Math.max(0, WORKER_WEATHER_TTL_MS - ageMs);
  const jitterMs = WORKER_WEATHER_JITTER_MIN_MS + Math.random() * WORKER_WEATHER_JITTER_RANGE_MS;
  return Math.max(WEATHER_POLL_INTERVAL_MS, remainingMs + jitterMs);
}

export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>): { mock?: string } => ({
    mock: typeof search.mock === 'string' ? search.mock : undefined,
  }),
  loader: () =>
    WEATHER_FETCH_URL
      ? { cache: {} as WeatherCache, nowMs: Date.now() }
      : getWeatherSnapshot(),
  component: DashboardPage,
});

function DashboardPage() {
  const { mock } = Route.useSearch();
  const initial = Route.useLoaderData();
  const fetchSnapshot = useServerFn(getWeatherSnapshot);

  const [serverCache, setServerCache] = useState<WeatherCache>(initial.cache);
  const [nowMs, setNowMs] = useState<number>(initial.nowMs);
  const [clockNowMs, setClockNowMs] = useState<number>(initial.nowMs);
  const [expanded, setExpanded] = useState(false);
  const [activeAirport, setActiveAirport] = useState<AirportEntry>(HOME_AIRPORT);
  const [extraAirports, setExtraAirports] = useState<AirportEntry[]>([]);
  const [loadingAirportsIndex, setLoadingAirportsIndex] = useState(false);
  const [remoteMetarCache, setRemoteMetarCache] = useState<RemoteMetarCache | null>(null);
  const [loadingRemoteMetar, setLoadingRemoteMetar] = useState(false);
  const [remoteTafByKey, setRemoteTafByKey] = useState<Record<string, RemoteTafEntry>>({});
  const remoteTafByKeyRef = useRef(remoteTafByKey);
  remoteTafByKeyRef.current = remoteTafByKey;
  const [loadingRemoteTaf, setLoadingRemoteTaf] = useState(false);
  const [searchResetSignal, setSearchResetSignal] = useState(0);

  const burnIn = useBurnIn();
  const nextWeatherFetchAtMsRef = useRef(0);
  const nextConusFetchAtMsRef = useRef(0);
  const airportsIndexRequestedRef = useRef(false);
  const mockData = getMockWeather(mock, nowMs);
  const isMock = Boolean(mockData);
  const hasLocalMetar = Boolean(serverCache.metar?.data);
  const isHome = isHomeAirport(activeAirport);
  const activeGridCoords = useMemo(
    () => ({ lat: activeAirport.lat, lon: activeAirport.lon }),
    [activeAirport.lat, activeAirport.lon]
  );

  const loadAirportsIndex = useCallback(() => {
    if (airportsIndexRequestedRef.current) return;
    airportsIndexRequestedRef.current = true;
    setLoadingAirportsIndex(true);
    void (async () => {
      try {
        const res = await fetch(AIRPORTS_INDEX_URL, { headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as { airports?: AirportEntry[] } | AirportEntry[];
        const list = Array.isArray(payload)
          ? payload
          : Array.isArray(payload?.airports)
            ? payload.airports
            : [];
        if (list.length > 0) {
          setExtraAirports(list);
        }
      } catch {
        // Allow retry on next focus if the request failed transiently
        airportsIndexRequestedRef.current = false;
      } finally {
        setLoadingAirportsIndex(false);
      }
    })();
  }, []);

  const handleClientUpdate = useCallback((updatedMs: number) => {
    setNowMs(updatedMs);
  }, []);

  const clientCache = useClientWeather(isMock, handleClientUpdate, activeGridCoords);

  // Live 1-second clock
  useEffect(() => {
    setClockNowMs(Date.now());
    const id = setInterval(() => {
      setClockNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, []);

  // Poll weather snapshot (R2 custom domain in prod, /api/weather in dev:worker, Nitro locally)
  useEffect(() => {
    if (burnIn.sleepActive) return;

    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const scheduleNext = (delayMs: number) => {
      if (!active) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void refresh();
      }, delayMs);
    };

    const refresh = async () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.hidden) return;

      const currentMs = Date.now();
      if (getMockWeather(mock, currentMs)) {
        nextWeatherFetchAtMsRef.current = currentMs + WEATHER_POLL_INTERVAL_MS;
        if (active) setNowMs(currentMs);
        scheduleNext(WEATHER_POLL_INTERVAL_MS);
        return;
      }

      controller?.abort();
      const ac = new AbortController();
      controller = ac;

      let nextDelayMs = getNextWeatherDelayMs();
      try {
        if (WEATHER_FETCH_URL) {
          const res = await fetch(WEATHER_FETCH_URL, {
            headers: { Accept: 'application/json' },
            signal: ac.signal,
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const cache = (await res.json()) as WeatherCache;
          if (active) {
            nextDelayMs = getNextWeatherDelayMs(cache);
            setServerCache((prev) => mergeServerWeatherCache(prev, cache));
            setNowMs(Date.now());
          }
        } else {
          const snap = await fetchSnapshot();
          if (active) {
            setServerCache((prev) => mergeServerWeatherCache(prev, snap.cache));
            setNowMs(snap.nowMs);
          }
        }
      } catch {
        if (!active || ac.signal.aborted) return;
        // Keep last good snapshot on transient failure
      }

      if (active && !ac.signal.aborted) {
        nextWeatherFetchAtMsRef.current = Date.now() + nextDelayMs;
        scheduleNext(nextDelayMs);
      }
    };

    const onVisibilityChange = () => {
      if (!document.hidden && active) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        const remaining = nextWeatherFetchAtMsRef.current - Date.now();
        if (remaining <= 0) {
          void refresh();
        } else {
          scheduleNext(remaining);
        }
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    const remaining = nextWeatherFetchAtMsRef.current - Date.now();
    if (remaining <= 0) {
      void refresh();
    } else {
      scheduleNext(remaining);
    }

    return () => {
      active = false;
      controller?.abort();
      if (timer) clearTimeout(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [burnIn.sleepActive, fetchSnapshot, mock]);

  // Lazily load CONUS METARs in the background after initial local weather renders
  useEffect(() => {
    if (burnIn.sleepActive || isMock || !hasLocalMetar) return;

    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;
    let controller: AbortController | null = null;

    const cancelScheduled = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (idleId !== null && typeof cancelIdleCallback === 'function') {
        cancelIdleCallback(idleId);
        idleId = null;
      }
    };

    const scheduleIdleFetch = () => {
      if (!active) return;
      cancelScheduled();
      if (typeof requestIdleCallback === 'function') {
        idleId = requestIdleCallback(
          () => {
            idleId = null;
            void refreshConus();
          },
          { timeout: 3_000 }
        );
      } else {
        timer = setTimeout(() => {
          timer = null;
          void refreshConus();
        }, 1_500);
      }
    };

    const scheduleNext = (delayMs: number) => {
      if (!active) return;
      cancelScheduled();
      timer = setTimeout(() => {
        timer = null;
        void refreshConus();
      }, delayMs);
    };

    const refreshConus = async () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.hidden) return;

      controller?.abort();
      const ac = new AbortController();
      controller = ac;

      let nextDelayMs = WORKER_WEATHER_TTL_MS + WORKER_WEATHER_JITTER_MIN_MS + Math.random() * WORKER_WEATHER_JITTER_RANGE_MS;
      try {
        const res = await fetch(METAR_CONUS_URL, {
          headers: { Accept: 'application/json' },
          signal: ac.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as { data?: WeatherCache['metarConus'] extends infer T ? T extends { data?: infer D } ? D : never : never; fetched?: number };
        if (active && Array.isArray(payload.data) && payload.data.length > 0) {
          const fetchedSec =
            typeof payload.fetched === 'number' && payload.fetched > 0
              ? payload.fetched
              : Date.now() / 1000;
          const entry = { data: payload.data, fetched: fetchedSec };
          nextDelayMs = getNextWeatherDelayMs({ metar: entry });
          setServerCache((prev) => ({
            ...prev,
            metarConus: entry,
          }));
          setNowMs(Date.now());
        } else if (active) {
          nextDelayMs = WEATHER_POLL_INTERVAL_MS;
        }
      } catch {
        if (!active || ac.signal.aborted) return;
        nextDelayMs = 60_000;
      }

      if (active && !ac.signal.aborted) {
        nextConusFetchAtMsRef.current = Date.now() + nextDelayMs;
        scheduleNext(nextDelayMs);
      }
    };

    const onVisibilityChange = () => {
      if (!document.hidden && active) {
        const remaining = nextConusFetchAtMsRef.current - Date.now();
        if (remaining <= 0) {
          scheduleIdleFetch();
        } else {
          scheduleNext(remaining);
        }
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    const remaining = nextConusFetchAtMsRef.current - Date.now();
    if (remaining <= 0) {
      scheduleIdleFetch();
    } else {
      scheduleNext(remaining);
    }

    return () => {
      active = false;
      controller?.abort();
      cancelScheduled();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [burnIn.sleepActive, hasLocalMetar, isMock]);

  // Toggle body.radarfull and collapse expanded radar after 5 minutes of inactivity
  useEffect(() => {
    document.body.classList.toggle('radarfull', expanded);
    if (!expanded) return;

    let lastActivityMs = Date.now();
    const markActivity = () => {
      lastActivityMs = Date.now();
    };
    const onBlur = () => {
      setTimeout(() => {
        if (document.activeElement?.tagName === 'IFRAME') {
          markActivity();
        }
      }, 0);
    };

    document.addEventListener('pointermove', markActivity, { passive: true });
    document.addEventListener('pointerdown', markActivity, { passive: true });
    document.addEventListener('wheel', markActivity, { passive: true });
    document.addEventListener('keydown', markActivity);
    window.addEventListener('blur', onBlur);

    const timer = setInterval(() => {
      if (Date.now() - lastActivityMs >= RADAR_EXPAND_TIMEOUT_MS) {
        setExpanded(false);
      }
    }, 1000);

    return () => {
      clearInterval(timer);
      document.removeEventListener('pointermove', markActivity);
      document.removeEventListener('pointerdown', markActivity);
      document.removeEventListener('wheel', markActivity);
      document.removeEventListener('keydown', markActivity);
      window.removeEventListener('blur', onBlur);
      document.body.classList.remove('radarfull');
    };
  }, [expanded]);

  // Lazily warm the static US airport directory on idle after initial local weather renders
  useEffect(() => {
    if (burnIn.sleepActive || !hasLocalMetar) return;
    if (airportsIndexRequestedRef.current) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;
    if (typeof requestIdleCallback === 'function') {
      idleId = requestIdleCallback(
        () => {
          idleId = null;
          loadAirportsIndex();
        },
        { timeout: 5_000 }
      );
    } else {
      timer = setTimeout(() => {
        timer = null;
        loadAirportsIndex();
      }, 2_500);
    }

    return () => {
      if (timer) clearTimeout(timer);
      if (idleId !== null && typeof cancelIdleCallback === 'function') {
        cancelIdleCallback(idleId);
      }
    };
  }, [burnIn.sleepActive, hasLocalMetar, loadAirportsIndex]);

  const handleToggleExpand = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  const handleCollapse = useCallback(() => {
    setExpanded(false);
  }, []);

  const handleSelectAirport = useCallback((airport: AirportEntry) => {
    setActiveAirport(airport);
    setRemoteMetarCache(null);
  }, []);

  const handleResetToHome = useCallback(() => {
    setActiveAirport(HOME_AIRPORT);
    setRemoteMetarCache(null);
    setLoadingRemoteMetar(false);
    setSearchResetSignal((s) => s + 1);
  }, []);

  const liveCache: WeatherCache = useMemo(
    () => ({
      ...serverCache,
      ...clientCache,
    }),
    [serverCache, clientCache]
  );
  const activeData = mockData || liveCache;

  const localReports = useMemo(() => fresh(activeData, 'metar', 10800, nowMs) || [], [activeData, nowMs]);
  const conusReports = useMemo(
    () => (isMock ? [] : fresh(activeData, 'metarConus', 10800, nowMs) || []),
    [activeData, isMock, nowMs]
  );

  const airportIndex = useMemo(
    () => buildAirportIndex(localReports, conusReports, extraAirports),
    [localReports, conusReports, extraAirports]
  );

  const metarByIcao = useMemo(() => {
    const map = new Map<string, MetarObservation>();
    const combined = mergeMetarObservationsByKey(localReports, conusReports, remoteMetarCache?.data);
    for (const obs of combined) {
      const key = obs.icaoId.toUpperCase();
      const prev = map.get(key);
      if (!prev || obs.obsTime > prev.obsTime || (obs.obsTime === prev.obsTime && hasFullMetarObs(obs) && !hasFullMetarObs(prev))) {
        map.set(key, obs);
      }
    }
    return map;
  }, [localReports, conusReports, remoteMetarCache]);

  const mergedReports = useMemo(
    () => mergeMetarObservationsByKey(localReports, conusReports, remoteMetarCache?.data),
    [localReports, conusReports, remoteMetarCache]
  );

  const resolvedMetar = useMemo(
    () => resolveActiveMetar(activeAirport, mergedReports, nowMs / 1000),
    [activeAirport, mergedReports, nowMs]
  );

  const metar = resolvedMetar?.metar ?? null;
  const targetRemoteIcao = useMemo(() => {
    if (isMock || isHome) return null;
    const candidate = (
      resolvedMetar?.metar.icaoId ||
      activeAirport.icaoId ||
      (activeAirport.faaId && activeAirport.faaId.length === 3 ? `K${activeAirport.faaId}` : '') ||
      activeAirport.id
    )
      .trim()
      .toUpperCase();
    if (!VALID_ICAO_RE.test(candidate)) return null;
    const alreadyFull = localReports.some(
      (obs) => obs.icaoId.toUpperCase() === candidate && hasFullMetarObs(obs)
    );
    return alreadyFull ? null : candidate;
  }, [isMock, isHome, resolvedMetar, activeAirport, localReports]);

  // Fetch full METAR observation (with 3-hour trend history) on demand for stations outside local 150 NM cache
  useEffect(() => {
    if (!targetRemoteIcao || burnIn.sleepActive) {
      setLoadingRemoteMetar(false);
      return;
    }

    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const pollRemote = async () => {
      if (!active) return;
      controller?.abort();
      const ac = new AbortController();
      controller = ac;
      setLoadingRemoteMetar(true);
      let nextDelayMs = WORKER_WEATHER_TTL_MS;
      try {
        const res = await fetch(`${METAR_DETAIL_URL}?id=${encodeURIComponent(targetRemoteIcao)}`, {
          headers: { Accept: 'application/json' },
          signal: ac.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as {
          icaoId?: string;
          fetched?: number;
          data?: MetarObservation[];
        };
        if (active && Array.isArray(payload.data)) {
          setRemoteMetarCache({
            icaoId: targetRemoteIcao,
            data: payload.data,
            fetched:
              typeof payload.fetched === 'number' && payload.fetched > 0
                ? payload.fetched
                : Date.now() / 1000,
          });
          setNowMs(Date.now());
        }
      } catch (err) {
        if (!active || ac.signal.aborted) return;
        nextDelayMs = WEATHER_POLL_INTERVAL_MS;
        const message = err instanceof Error ? err.message : String(err);
        setRemoteMetarCache((prev) =>
          prev?.icaoId === targetRemoteIcao
            ? { ...prev, error: message }
            : { icaoId: targetRemoteIcao, data: [], fetched: 0, error: message }
        );
      } finally {
        if (active) setLoadingRemoteMetar(false);
      }

      if (active && !ac.signal.aborted) {
        timer = setTimeout(() => {
          void pollRemote();
        }, nextDelayMs);
      }
    };

    void pollRemote();

    return () => {
      active = false;
      controller?.abort();
      if (timer) clearTimeout(timer);
    };
  }, [targetRemoteIcao, burnIn.sleepActive]);

  const metarFetchedSec =
    targetRemoteIcao && remoteMetarCache?.icaoId === targetRemoteIcao && remoteMetarCache.fetched > 0
      ? remoteMetarCache.fetched
      : activeData.metar?.fetched;

  const tafPrimaryId = useMemo(() => {
    if (isMock || isHome) return '';
    const candidate = (activeAirport.icaoId || activeAirport.id).trim().toUpperCase();
    return VALID_ICAO_RE.test(candidate) ? candidate : '';
  }, [isMock, isHome, activeAirport.icaoId, activeAirport.id]);

  const tafCacheKey =
    isMock || isHome
      ? ''
      : `${tafPrimaryId}|${activeAirport.lat.toFixed(3)},${activeAirport.lon.toFixed(3)}`;

  // Fetch TAF on demand for non-home airports; server falls back to closest TAF within 150 NM
  useEffect(() => {
    if (!tafCacheKey || burnIn.sleepActive) {
      setLoadingRemoteTaf(false);
      return;
    }

    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const params = new URLSearchParams();
    if (tafPrimaryId) params.set('id', tafPrimaryId);
    params.set('lat', activeAirport.lat.toFixed(4));
    params.set('lon', activeAirport.lon.toFixed(4));
    const requestUrl = `${TAF_DETAIL_URL}?${params.toString()}`;

    const scheduleNext = (delayMs: number) => {
      if (!active) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void pollTaf();
      }, delayMs);
    };

    const pollTaf = async () => {
      if (!active) return;
      controller?.abort();
      const ac = new AbortController();
      controller = ac;
      setLoadingRemoteTaf(true);
      let nextDelayMs = TAF_CACHE_TTL_MS;

      try {
        const res = await fetch(requestUrl, {
          headers: { Accept: 'application/json' },
          signal: ac.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as {
          icaoId?: string;
          fetched?: number;
          text?: string;
          distanceNm?: number | null;
          isBorrowed?: boolean;
        };
        if (active) {
          const entry: RemoteTafEntry = {
            icaoId: (payload.icaoId || tafPrimaryId || activeAirport.id).toUpperCase(),
            text: typeof payload.text === 'string' ? payload.text.trim() : '',
            fetched:
              typeof payload.fetched === 'number' && payload.fetched > 0
                ? payload.fetched
                : Date.now() / 1000,
            distanceNm: payload.distanceNm ?? null,
            isBorrowed: Boolean(payload.isBorrowed),
          };
          setRemoteTafByKey((prev) => ({ ...prev, [tafCacheKey]: entry }));
        }
      } catch (err) {
        if (!active || ac.signal.aborted) return;
        nextDelayMs = WEATHER_POLL_INTERVAL_MS;
        const message = err instanceof Error ? err.message : String(err);
        setRemoteTafByKey((prev) => {
          const existing = prev[tafCacheKey];
          return {
            ...prev,
            [tafCacheKey]: existing
              ? { ...existing, error: message }
              : { icaoId: tafPrimaryId || activeAirport.id, text: '', fetched: 0, error: message },
          };
        });
      } finally {
        if (active) setLoadingRemoteTaf(false);
      }

      scheduleNext(nextDelayMs);
    };

    const existing = remoteTafByKeyRef.current[tafCacheKey];
    if (existing && existing.fetched > 0 && Date.now() - existing.fetched * 1000 < TAF_CACHE_TTL_MS) {
      setLoadingRemoteTaf(false);
      const remaining = Math.max(1_000, TAF_CACHE_TTL_MS - (Date.now() - existing.fetched * 1000));
      scheduleNext(remaining);
    } else {
      void pollTaf();
    }

    return () => {
      active = false;
      controller?.abort();
      if (timer) clearTimeout(timer);
    };
  }, [tafCacheKey, tafPrimaryId, activeAirport.id, activeAirport.lat, activeAirport.lon, burnIn.sleepActive]);

  const activeTafEntry = tafCacheKey ? remoteTafByKey[tafCacheKey] : undefined;
  const activeTafOverride =
    !isMock && !isHome && tafCacheKey
      ? {
          icaoId: activeTafEntry?.icaoId ?? (tafPrimaryId || activeAirport.id),
          text: activeTafEntry?.text ?? '',
          distanceNm: activeTafEntry?.distanceNm ?? null,
          isBorrowed: activeTafEntry?.isBorrowed ?? false,
          loading: loadingRemoteTaf && !activeTafEntry?.fetched,
          error: activeTafEntry?.error,
        }
      : undefined;

  const forecastAnchorMs = Math.floor(clockNowMs / 3600000) * 3600000;
  const activeTimeZone = activeAirport.timeZone || activeData.grid?.data?.timeZone;
  const activeAirportWithZone = useMemo(
    () =>
      activeTimeZone && activeTimeZone !== activeAirport.timeZone
        ? { ...activeAirport, timeZone: activeTimeZone }
        : activeAirport,
    [activeAirport, activeTimeZone]
  );

  return (
    <>
      <div
        id="stage"
        style={
          {
            '--shift-x': `${burnIn.shiftX}px`,
            '--shift-y': `${burnIn.shiftY}px`,
          } as CSSProperties
        }
      >
        <HeaderBar
          clockNowMs={clockNowMs}
          timeZone={activeTimeZone}
          activeAirport={activeAirportWithZone}
          airports={airportIndex}
          metarByIcao={metarByIcao}
          isLoadingIndex={loadingAirportsIndex}
          searchResetSignal={searchResetSignal}
          onFocusSearch={loadAirportsIndex}
          onSelectAirport={handleSelectAirport}
          onResetAirport={handleResetToHome}
          onRefreshSweep={burnIn.triggerManualSweep}
          onSleepScreen={burnIn.triggerManualSleep}
        />
        <main id="main">
          <StatusBanner
            metar={metar}
            data={activeData}
            nowMs={nowMs}
            activeAirport={activeAirportWithZone}
            distanceNm={resolvedMetar?.distanceNm ?? null}
            isBorrowed={resolvedMetar?.isBorrowed ?? false}
            metarFetchedSec={metarFetchedSec}
            loadingRemote={loadingRemoteMetar}
          />
          <TopMetricsGrid
            metar={metar}
            reports={mergedReports}
            nowMs={nowMs}
            activeAirport={activeAirportWithZone}
          />
          <div className="dashboard">
            <div className="leftstack">
              <ForecastSection
                data={activeData}
                nowMs={nowMs}
                anchorNowMs={forecastAnchorMs}
                activeAirport={activeAirportWithZone}
                timeZone={activeTimeZone}
              />
              <AdvisoriesSection
                data={activeData}
                nowMs={nowMs}
                activeAirport={activeAirport}
              />
              <div className="bottomreports">
                <WindsAloftSection
                  data={activeData}
                  nowMs={nowMs}
                />
                <RawReportsSection
                  metar={metar}
                  data={activeData}
                  nowMs={nowMs}
                  activeAirport={activeAirport}
                  tafOverride={activeTafOverride}
                />
              </div>
            </div>
            <RadarPanel
              data={activeData}
              nowMs={nowMs}
              activeAirport={activeAirport}
              airports={airportIndex}
              mock={mock}
              sleepActive={burnIn.sleepActive}
              expanded={expanded}
              onToggleExpand={handleToggleExpand}
              onCollapse={handleCollapse}
              onSelectAirport={handleSelectAirport}
              onIdleReset={handleResetToHome}
            />
          </div>
        </main>
        <footer>
          Nearby observations and model forecasts are informational only. Obtain an official weather briefing
          before flight.
        </footer>
      </div>

      <div
        id="burnin-sweep"
        key={burnIn.sweepKey}
        className={burnIn.sweepActive ? 'active' : undefined}
        style={{ '--sweep-duration': `${burnIn.sweepDurationSeconds}s` } as CSSProperties}
        aria-hidden="true"
        onPointerDown={burnIn.handleSweepPointerDown}
      />
      <div
        id="burnin-sleep"
        className={burnIn.sleepActive ? 'active' : undefined}
        aria-hidden="true"
        onPointerDown={burnIn.handleSleepPointerDown}
      />
    </>
  );
}
