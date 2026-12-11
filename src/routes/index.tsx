import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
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

const RADAR_EXPAND_TIMEOUT_MS = 60 * 1000;
const WEATHER_POLL_INTERVAL_MS = 30 * 1000;

export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>): { mock?: string } => ({
    mock: typeof search.mock === 'string' ? search.mock : undefined,
  }),
  loader: () => getWeatherSnapshot(),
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

  // Poll server AviationWeather.gov cache every 30s (or refresh mock timestamps)
  useEffect(() => {
    let active = true;

    const refresh = async () => {
      const currentMs = Date.now();
      if (getMockWeather(mock, currentMs)) {
        if (active) setNowMs(currentMs);
        return;
      }
      try {
        const snap = await fetchSnapshot();
        if (active) {
          setServerCache(snap.cache);
          setNowMs(snap.nowMs);
        }
      } catch {
        // Keep last good snapshot on transient failure
      }
    };

    void refresh();
    const id = setInterval(() => {
      void refresh();
    }, WEATHER_POLL_INTERVAL_MS);

    return () => {
      active = false;
      clearInterval(id);
    };
  }, [fetchSnapshot, mock]);

  // Toggle body.radarfull and enforce 60s expanded radar auto-revert
  useEffect(() => {
    document.body.classList.toggle('radarfull', expanded);
    if (!expanded) return;

    const timer = setTimeout(() => {
      setExpanded(false);
    }, RADAR_EXPAND_TIMEOUT_MS);

    return () => {
      clearTimeout(timer);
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
