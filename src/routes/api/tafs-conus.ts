import { createFileRoute } from '@tanstack/react-router';
import { getConusTafSnapshot } from '~/server/weatherCache';

const CACHE_TTL_SEC = 300;

function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((token) => {
    const trimmed = token.trim();
    return trimmed === etag || trimmed === '*';
  });
}

export const Route = createFileRoute('/api/tafs-conus')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const snapshot = getConusTafSnapshot();
        if (snapshot.data.length === 0) {
          return Response.json(snapshot, {
            headers: { 'Cache-Control': 'no-store' },
          });
        }

        const etag = `"tafs-${Math.floor(snapshot.fetched)}-${snapshot.data.length}"`;
        const headers = {
          'Cache-Control': `public, max-age=${CACHE_TTL_SEC}`,
          ETag: etag,
          ...(snapshot.fetched > 0 ? { 'X-Fetched-At': String(Math.floor(snapshot.fetched)) } : {}),
        };

        if (matchesIfNoneMatch(request.headers.get('If-None-Match'), etag)) {
          return new Response(null, { status: 304, headers });
        }

        return Response.json(snapshot, { headers });
      },
      HEAD: async () => {
        const snapshot = getConusTafSnapshot();
        const etag =
          snapshot.data.length > 0
            ? `"tafs-${Math.floor(snapshot.fetched)}-${snapshot.data.length}"`
            : undefined;
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': snapshot.data.length > 0 ? `public, max-age=${CACHE_TTL_SEC}` : 'no-store',
            ...(etag ? { ETag: etag } : {}),
          },
        });
      },
    },
  },
});
