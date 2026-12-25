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
import type { AloftData, CacheEntry, NwsGridData, RadarMetaData } from '~/types/weather';

const DEFAULT_COORDS: ClientCoords = { lat: FIELD_LAT, lon: FIELD_LON };

export function useClientWeather(
  disabled: boolean,
  onUpdate?: (nowMs: number) => void,
  coords: ClientCoords = DEFAULT_COORDS
): ClientWeatherCache {
  const [radarEntry, setRadarEntry] = useState<CacheEntry<RadarMetaData> | undefined>(undefined);
  const [gridByKey, setGridByKey] = useState<Record<string, CacheEntry<NwsGridData>>>({});
  const [aloftByKey, setAloftByKey] = useState<Record<string, CacheEntry<AloftData>>>({});

  const gridByKeyRef = useRef(gridByKey);
  gridByKeyRef.current = gridByKey;
  const aloftByKeyRef = useRef(aloftByKey);
  aloftByKeyRef.current = aloftByKey;

  const lat = coords.lat;
  const lon = coords.lon;
  const key = coordsCacheKey({ lat, lon });

  // Radar metadata stays global so switching airports never interrupts or re-fetches it
  useEffect(() => {
    if (disabled) return;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const spec = CLIENT_FEEDS.radar;

    const pollRadar = async () => {
      if (controller.signal.aborted) return;

      let nextDelay = spec.intervalMs;
      try {
        const data = await fetchClientFeed('radar', controller.signal);
        if (controller.signal.aborted) return;
        const nowMs = Date.now();
        setRadarEntry({ data, fetched: nowMs / 1000 });
        onUpdate?.(nowMs);
      } catch (err) {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        nextDelay = CLIENT_ERROR_RETRY_MS;
        setRadarEntry((existing) =>
          existing ? { ...existing, error: message } : { error: message, fetched: 0 }
        );
      }

      if (!controller.signal.aborted) {
        timer = setTimeout(() => {
          void pollRadar();
        }, nextDelay);
      }
    };

    void pollRadar();

    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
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
        const data = await fetchClientFeed('grid', controller.signal, fetch, { lat, lon });
        if (controller.signal.aborted) return;
        const nowMs = Date.now();
        setGridByKey((prev) => ({
          ...prev,
          [key]: { data, fetched: nowMs / 1000 },
        }));
        onUpdate?.(nowMs);
      } catch (err) {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        // Out-of-coverage / 404 responses shouldn't be retried aggressively every 30s
        nextDelay = /\bHTTP 404\b/.test(message) ? spec.intervalMs : CLIENT_ERROR_RETRY_MS;
        setGridByKey((prev) => {
          const existing = prev[key];
          return {
            ...prev,
            [key]: existing ? { ...existing, error: message } : { error: message, fetched: 0 },
          };
        });
      }

      scheduleNext(nextDelay);
    };

    const existing = gridByKeyRef.current[key];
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
  }, [disabled, key, lat, lon, onUpdate]);

  // Coordinate-keyed Open-Meteo winds aloft (cancels in-flight fetch on switch, keeps previous entries cached)
  useEffect(() => {
    if (disabled) return;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const spec = CLIENT_FEEDS.aloft;

    const scheduleNext = (delayMs: number) => {
      if (controller.signal.aborted) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void pollAloft();
      }, delayMs);
    };

    const pollAloft = async () => {
      if (controller.signal.aborted) return;

      let nextDelay = spec.intervalMs;
      try {
        const data = await fetchClientFeed('aloft', controller.signal, fetch, { lat, lon });
        if (controller.signal.aborted) return;
        const nowMs = Date.now();
        setAloftByKey((prev) => ({
          ...prev,
          [key]: { data, fetched: nowMs / 1000 },
        }));
        onUpdate?.(nowMs);
      } catch (err) {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        nextDelay = CLIENT_ERROR_RETRY_MS;
        setAloftByKey((prev) => {
          const existing = prev[key];
          return {
            ...prev,
            [key]: existing ? { ...existing, error: message } : { error: message, fetched: 0 },
          };
        });
      }

      scheduleNext(nextDelay);
    };

    const existing = aloftByKeyRef.current[key];
    const nowMs = Date.now();
    if (isClientEntryFresh(existing, nowMs, spec.intervalMs)) {
      const ageMs = Math.max(0, nowMs - existing.fetched * 1000);
      scheduleNext(Math.max(1_000, spec.intervalMs - ageMs));
    } else {
      void pollAloft();
    }

    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [disabled, key, lat, lon, onUpdate]);

  const activeGrid = gridByKey[key];
  const activeAloft = aloftByKey[key];
  return useMemo(
    () => ({
      ...(radarEntry ? { radar: radarEntry } : {}),
      ...(activeGrid ? { grid: activeGrid } : {}),
      ...(activeAloft ? { aloft: activeAloft } : {}),
    }),
    [radarEntry, activeGrid, activeAloft]
  );
}
