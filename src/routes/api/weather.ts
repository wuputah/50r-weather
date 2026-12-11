import { createFileRoute } from '@tanstack/react-router';
import { getWeatherCacheSnapshot } from '~/server/weatherCache';

export const Route = createFileRoute('/api/weather')({
  server: {
    handlers: {
      GET: async () => {
        return Response.json(getWeatherCacheSnapshot(), {
          headers: { 'Cache-Control': 'no-store' },
        });
      },
      HEAD: async () => {
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      },
    },
  },
});
