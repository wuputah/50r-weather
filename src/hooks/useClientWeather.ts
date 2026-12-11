import { useEffect, useState } from 'react';
import {
  CLIENT_ERROR_RETRY_MS,
  CLIENT_FEEDS,
  fetchClientFeed,
  type ClientFeedKey,
  type ClientWeatherCache,
} from '~/lib/clientWeather';

export function useClientWeather(disabled: boolean, onUpdate?: (nowMs: number) => void): ClientWeatherCache {
  const [cache, setCache] = useState<ClientWeatherCache>({});

  useEffect(() => {
    if (disabled) return;

    const controller = new AbortController();
    const timers = new Map<ClientFeedKey, ReturnType<typeof setTimeout>>();

    const poll = async (key: ClientFeedKey) => {
      if (controller.signal.aborted) return;

      let nextDelay = CLIENT_FEEDS[key].intervalMs;
      try {
        const data = await fetchClientFeed(key, controller.signal);
        if (controller.signal.aborted) return;
        const nowMs = Date.now();
        setCache((prev) => ({
          ...prev,
          [key]: { data, fetched: nowMs / 1000 },
        }));
        onUpdate?.(nowMs);
      } catch (err) {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        nextDelay = CLIENT_ERROR_RETRY_MS;
        setCache((prev) => {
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

    for (const key of Object.keys(CLIENT_FEEDS) as ClientFeedKey[]) {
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

  return cache;
}
