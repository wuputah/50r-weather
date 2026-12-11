import { createServerFn } from '@tanstack/react-start';
import { setResponseHeader } from '@tanstack/react-start/server';
import { getWeatherCacheSnapshot } from '~/server/weatherCache';
import type { WeatherSnapshot } from '~/types/weather';

export const getWeatherSnapshot = createServerFn({ method: 'GET' }).handler(async (): Promise<WeatherSnapshot> => {
  setResponseHeader('cache-control', 'no-store');
  return {
    cache: getWeatherCacheSnapshot(),
    nowMs: Date.now(),
  };
});
