import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { AdvisoriesSection } from '~/components/AdvisoriesSection';
import { ForecastSection } from '~/components/ForecastSection';
import { HeaderBar } from '~/components/HeaderBar';
import { RadarPanel } from '~/components/RadarPanel';
import { RawReportsSection } from '~/components/RawReportsSection';
import { StatusBanner } from '~/components/StatusBanner';
import { TopMetricsGrid } from '~/components/TopMetricsGrid';
import { WindsAloftSection } from '~/components/WindsAloftSection';
import { useBurnIn } from '~/hooks/useBurnIn';
import { useClientWeather } from '~/hooks/useClientWeather';
import { selectPrimaryMetar } from '~/lib/aviation';
import { getMockWeather } from '~/lib/mock';
import { getWeatherSnapshot } from '~/server/weather.functions';
import type { CacheEntry, WeatherCache } from '~/types/weather';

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

  const burnIn = useBurnIn();
  const nextWeatherFetchAtMsRef = useRef(0);
  const nextConusFetchAtMsRef = useRef(0);
  const mockData = getMockWeather(mock, nowMs);
  const isMock = Boolean(mockData);
  const hasLocalMetar = Boolean(serverCache.metar?.data);

  const handleClientUpdate = useCallback((updatedMs: number) => {
    setNowMs(updatedMs);
  }, []);

  const clientCache = useClientWeather(isMock, handleClientUpdate);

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

  const handleToggleExpand = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  const handleCollapse = useCallback(() => {
    setExpanded(false);
  }, []);

  const liveCache: WeatherCache = {
    ...serverCache,
    ...clientCache,
  };
  const activeData = mockData || liveCache;
  const { metar, reports } = selectPrimaryMetar(activeData, nowMs);
  const forecastAnchorMs = Math.floor(clockNowMs / 3600000) * 3600000;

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
          onRefreshSweep={burnIn.triggerManualSweep}
          onSleepScreen={burnIn.triggerManualSleep}
        />
        <main id="main">
          <StatusBanner metar={metar} data={activeData} nowMs={nowMs} />
          <TopMetricsGrid metar={metar} reports={reports} nowMs={nowMs} />
          <div className="dashboard">
            <div className="leftstack">
              <ForecastSection data={activeData} nowMs={nowMs} anchorNowMs={forecastAnchorMs} />
              <AdvisoriesSection data={activeData} nowMs={nowMs} />
              <div className="bottomreports">
                <WindsAloftSection data={activeData} nowMs={nowMs} />
                <RawReportsSection metar={metar} data={activeData} nowMs={nowMs} />
              </div>
            </div>
            <RadarPanel
              data={activeData}
              nowMs={nowMs}
              mock={mock}
              sleepActive={burnIn.sleepActive}
              expanded={expanded}
              onToggleExpand={handleToggleExpand}
              onCollapse={handleCollapse}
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
