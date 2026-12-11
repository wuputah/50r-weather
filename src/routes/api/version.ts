import { createFileRoute } from '@tanstack/react-router';
import { APP_VERSION } from '~/config/station';

export const Route = createFileRoute('/api/version')({
  server: {
    handlers: {
      GET: async () => {
        return Response.json(
          { version: APP_VERSION },
          { headers: { 'Cache-Control': 'no-store' } }
        );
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
