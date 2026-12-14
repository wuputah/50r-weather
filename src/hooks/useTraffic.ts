import { useEffect, useState } from 'react';
import { ADSB_POLL_INTERVAL_MS, ADSB_STALE_MS } from '~/config/station';
import { getMockTraffic } from '~/lib/traffic';
import type { TrafficSnapshot } from '~/types/traffic';

const ERROR_RETRY_MS = 15_000;
const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '');

interface UseTrafficOptions {
  enabled: boolean;
  paused: boolean;
  mock?: string;
}

export function useTraffic({ enabled, paused, mock }: UseTrafficOptions): TrafficSnapshot | null {
  const [liveSnapshot, setLiveSnapshot] = useState<TrafficSnapshot | null>(null);
  const [mockSnapshot, setMockSnapshot] = useState<TrafficSnapshot | null>(() =>
    enabled ? getMockTraffic(mock, Date.now()) : null
  );

  const isMock = Boolean(getMockTraffic(mock, 0));

  // Mock traffic loop (zero network requests)
  useEffect(() => {
    if (!enabled || !isMock) {
      setMockSnapshot(null);
      return;
    }

    const update = () => {
      setMockSnapshot(getMockTraffic(mock, Date.now()));
    };
    update();

    if (paused) return;
    const id = setInterval(update, ADSB_POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [enabled, isMock, mock, paused]);

  // Live /api/traffic loop (only while enabled, awake, and visible)
  useEffect(() => {
    if (!enabled) {
      setLiveSnapshot(null);
      return;
    }
    if (isMock || paused) return;

    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const scheduleNext = (delayMs: number) => {
      if (!active) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void poll();
      }, delayMs);
    };

    const poll = async () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.hidden) return;

      controller?.abort();
      const ac = new AbortController();
      controller = ac;

      let nextDelay = ADSB_POLL_INTERVAL_MS;
      try {
        const res = await fetch(`${API_BASE}/api/traffic`, {
          headers: { Accept: 'application/json' },
          signal: ac.signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} ${res.statusText}`);
        }
        const data = (await res.json()) as TrafficSnapshot;
        if (!active) return;

        const clientNow = Date.now();
        const serverNow = data.serverNowMs ?? clientNow;
        const ageMs =
          data.fetchedMs > 0 ? Math.max(0, Math.min(ADSB_STALE_MS, serverNow - data.fetchedMs)) : 0;

        setLiveSnapshot({
          ...data,
          fetchedMs: data.fetchedMs > 0 ? clientNow - ageMs : 0,
        });

        if (data.error && data.aircraft.length === 0) {
          nextDelay = ERROR_RETRY_MS;
        }
      } catch (err) {
        if (!active || ac.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        nextDelay = ERROR_RETRY_MS;
        setLiveSnapshot((prev) => {
          if (prev && prev.fetchedMs > 0 && Date.now() - prev.fetchedMs <= ADSB_STALE_MS) {
            return { ...prev, error: message };
          }
          return {
            aircraft: [],
            fetchedMs: 0,
            upstreamNowMs: 0,
            source: 'adsb.fi',
            error: message,
          };
        });
      }

      scheduleNext(nextDelay);
    };

    const onVisibilityChange = () => {
      if (!document.hidden && active) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        void poll();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    void poll();

    return () => {
      active = false;
      controller?.abort();
      if (timer) clearTimeout(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [enabled, isMock, paused]);

  if (!enabled) return null;
  return isMock ? mockSnapshot : liveSnapshot;
}
