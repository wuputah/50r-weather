import { createFileRoute } from '@tanstack/react-router';
import { getConusMetarSnapshot } from '~/server/weatherCache';

export const Route = createFileRoute('/api/metars-conus')({
  server: {
    handlers: {
      GET: async () => {
        const snapshot = getConusMetarSnapshot();
        return Response.json(snapshot, {
          headers: {
            'Cache-Control': snapshot.data.length > 0 ? 'public, max-age=60' : 'no-store',
          },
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
