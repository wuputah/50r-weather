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
import type { WeatherCache } from '~/types/weather';

const RADAR_EXPAND_TIMEOUT_MS = 5 * 60 * 1000;
const WEATHER_POLL_INTERVAL_MS = 30 * 1000;
const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '');

export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>): { mock?: string } => ({
    mock: typeof search.mock === 'string' ? search.mock : undefined,
  }),
  loader: () =>
    API_BASE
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
  const lastWeatherFetchMsRef = useRef(0);
  const mockData = getMockWeather(mock, nowMs);
  const isMock = Boolean(mockData);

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

  // Poll server AviationWeather.gov cache every 30s (only while awake and visible)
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
        lastWeatherFetchMsRef.current = currentMs;
        if (active) setNowMs(currentMs);
        scheduleNext(WEATHER_POLL_INTERVAL_MS);
        return;
      }

      controller?.abort();
      const ac = new AbortController();
      controller = ac;

      try {
        if (API_BASE) {
          const res = await fetch(`${API_BASE}/api/weather`, {
            headers: { Accept: 'application/json' },
            signal: ac.signal,
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const cache = (await res.json()) as WeatherCache;
          if (active) {
            const fetchedAt = Date.now();
            lastWeatherFetchMsRef.current = fetchedAt;
            setServerCache(cache);
            setNowMs(fetchedAt);
          }
        } else {
          const snap = await fetchSnapshot();
          if (active) {
            lastWeatherFetchMsRef.current = Date.now();
            setServerCache(snap.cache);
            setNowMs(snap.nowMs);
          }
        }
      } catch {
        if (!active || ac.signal.aborted) return;
        // Keep last good snapshot on transient failure
      }

      if (active && !ac.signal.aborted) {
        scheduleNext(WEATHER_POLL_INTERVAL_MS);
      }
    };

    const onVisibilityChange = () => {
      if (!document.hidden && active) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        const elapsed = Date.now() - lastWeatherFetchMsRef.current;
        if (elapsed >= WEATHER_POLL_INTERVAL_MS) {
          void refresh();
        } else {
          scheduleNext(WEATHER_POLL_INTERVAL_MS - elapsed);
        }
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    const elapsed = Date.now() - lastWeatherFetchMsRef.current;
    if (elapsed >= WEATHER_POLL_INTERVAL_MS) {
      void refresh();
    } else {
      scheduleNext(WEATHER_POLL_INTERVAL_MS - elapsed);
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
