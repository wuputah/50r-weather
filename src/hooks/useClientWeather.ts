import { useEffect, useMemo, useRef, useState } from 'react';
import { FIELD_LAT, FIELD_LON } from '~/config/station';
import {
  CLIENT_ERROR_RETRY_MS,
  CLIENT_FEEDS,
  coordsCacheKey,
  fetchClientFeed,
  isClientEntryFresh,
  type ClientCoords,
  type ClientWeatherCache,
} from '~/lib/clientWeather';
import type { CacheEntry, NwsGridData } from '~/types/weather';

type StaticClientFeedKey = 'radar' | 'aloft';

const DEFAULT_COORDS: ClientCoords = { lat: FIELD_LAT, lon: FIELD_LON };

export function useClientWeather(
  disabled: boolean,
  onUpdate?: (nowMs: number) => void,
  gridCoords: ClientCoords = DEFAULT_COORDS
): ClientWeatherCache {
  const [staticCache, setStaticCache] = useState<Pick<ClientWeatherCache, StaticClientFeedKey>>({});
  const [gridByKey, setGridByKey] = useState<Record<string, CacheEntry<NwsGridData>>>({});
  const gridByKeyRef = useRef<Record<string, CacheEntry<NwsGridData>>>({});
  gridByKeyRef.current = gridByKey;

  const gridLat = gridCoords.lat;
  const gridLon = gridCoords.lon;
  const gridKey = coordsCacheKey({ lat: gridLat, lon: gridLon });

  // Radar & winds aloft stay independent so switching airports does not re-fetch radar metadata
  useEffect(() => {
    if (disabled) return;

    const controller = new AbortController();
    const timers = new Map<StaticClientFeedKey, ReturnType<typeof setTimeout>>();

    const poll = async (key: StaticClientFeedKey) => {
      if (controller.signal.aborted) return;

      let nextDelay = CLIENT_FEEDS[key].intervalMs;
      try {
        const data = await fetchClientFeed(key, controller.signal);
        if (controller.signal.aborted) return;
        const nowMs = Date.now();
        setStaticCache((prev) => ({
          ...prev,
          [key]: { data, fetched: nowMs / 1000 },
        }));
        onUpdate?.(nowMs);
      } catch (err) {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        nextDelay = CLIENT_ERROR_RETRY_MS;
        setStaticCache((prev) => {
          const existing = prev[key];
          return {
            ...prev,
            [key]: existing ? { ...existing, error: message } : { error: message, fetched: 0 },
          };
        });
      }

      if (!controller.signal.aborted) {
        timers.set(
          key,
          setTimeout(() => {
            void poll(key);
          }, nextDelay)
        );
      }
    };

    for (const key of ['radar', 'aloft'] as const) {
      void poll(key);
    }

    return () => {
      controller.abort();
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, [disabled, onUpdate]);

  // Coordinate-keyed NWS grid forecast (cancels in-flight fetch on switch, keeps previous entries cached)
  useEffect(() => {
    if (disabled) return;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const spec = CLIENT_FEEDS.grid;

    const scheduleNext = (delayMs: number) => {
      if (controller.signal.aborted) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void pollGrid();
      }, delayMs);
    };

    const pollGrid = async () => {
      if (controller.signal.aborted) return;

      let nextDelay = spec.intervalMs;
      try {
        const data = await fetchClientFeed('grid', controller.signal, fetch, {
          lat: gridLat,
          lon: gridLon,
        });
        if (controller.signal.aborted) return;
        const nowMs = Date.now();
        setGridByKey((prev) => ({
          ...prev,
          [gridKey]: { data, fetched: nowMs / 1000 },
        }));
        onUpdate?.(nowMs);
      } catch (err) {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        // Out-of-coverage / 404 responses shouldn't be retried aggressively every 30s
        nextDelay = /\bHTTP 404\b/.test(message) ? spec.intervalMs : CLIENT_ERROR_RETRY_MS;
        setGridByKey((prev) => {
          const existing = prev[gridKey];
          return {
            ...prev,
            [gridKey]: existing ? { ...existing, error: message } : { error: message, fetched: 0 },
          };
        });
      }

      scheduleNext(nextDelay);
    };

    const existing = gridByKeyRef.current[gridKey];
    const nowMs = Date.now();
    if (isClientEntryFresh(existing, nowMs, spec.intervalMs)) {
      const ageMs = Math.max(0, nowMs - existing.fetched * 1000);
      scheduleNext(Math.max(1_000, spec.intervalMs - ageMs));
    } else {
      void pollGrid();
    }

    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [disabled, gridKey, gridLat, gridLon, onUpdate]);

  const activeGrid = gridByKey[gridKey];
  return useMemo(
    () => ({
      ...staticCache,
      ...(activeGrid ? { grid: activeGrid } : {}),
    }),
    [staticCache, activeGrid]
  );
}
