import { createFileRoute } from '@tanstack/react-router';
import { awcTafUrl, isValidIcaoId } from '~/server/metarDetail';

const CACHE_TTL_SEC = 300;
const USER_AGENT = 'LFC-TV clubhouse display';

export const Route = createFileRoute('/api/taf')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const rawId = url.searchParams.get('id');
        if (!isValidIcaoId(rawId)) {
          return Response.json(
            { error: 'Invalid ICAO station id' },
            { status: 400, headers: { 'Cache-Control': 'no-store' } }
          );
        }

        const icaoId = rawId.trim().toUpperCase();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error('Request timed out')), 15_000);
        try {
          const res = await fetch(awcTafUrl(icaoId), {
            headers: {
              'User-Agent': USER_AGENT,
              Accept: 'text/plain',
            },
            signal: controller.signal,
          });
          if (!res.ok && res.status !== 204) {
            throw new Error(`HTTP ${res.status} ${res.statusText}`);
          }

          const fetched = Date.now() / 1000;
          const text = res.status === 204 ? '' : (await res.text()).replace(/\r\n/g, '\n').trim();

          return Response.json(
            { icaoId, fetched, text },
            {
              status: 200,
              headers: {
                'Cache-Control': `public, max-age=${CACHE_TTL_SEC}`,
                'X-Fetched-At': String(Math.floor(fetched)),
              },
            }
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return Response.json(
            { error: msg },
            { status: 502, headers: { 'Cache-Control': 'no-store' } }
          );
        } finally {
          clearTimeout(timer);
        }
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
