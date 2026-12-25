import { createFileRoute } from '@tanstack/react-router';
import {
  awcMetarJsonUrl,
  isValidIcaoId,
  normalizeAwcMetarJson,
} from '~/server/metarDetail';
import type { MetarObservation } from '~/types/weather';

const CACHE_TTL_SEC = 60;
const USER_AGENT = 'LFC-TV clubhouse display';

export const Route = createFileRoute('/api/metar')({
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
          const res = await fetch(awcMetarJsonUrl(icaoId, 3), {
            headers: {
              'User-Agent': USER_AGENT,
              Accept: 'application/json',
            },
            signal: controller.signal,
          });
          if (!res.ok && res.status !== 204) {
            throw new Error(`HTTP ${res.status} ${res.statusText}`);
          }

          const fetched = Date.now() / 1000;
          let data: MetarObservation[] = [];
          if (res.status !== 204) {
            const raw = await res.text();
            const parsed = raw ? (JSON.parse(raw) as unknown) : [];
            data = normalizeAwcMetarJson(parsed);
          }

          return Response.json(
            { icaoId, fetched, data },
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
