import { createFileRoute } from '@tanstack/react-router';
import { getTrafficSnapshot } from '~/server/trafficCache';

export const Route = createFileRoute('/api/traffic')({
  server: {
    handlers: {
      GET: async () => {
        const snapshot = await getTrafficSnapshot();
        return Response.json(snapshot, {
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
