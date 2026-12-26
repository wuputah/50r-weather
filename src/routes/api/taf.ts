import { createFileRoute } from '@tanstack/react-router';
import {
  awcTafBboxUrl,
  awcTafUrl,
  isValidIcaoId,
  selectNearestAwcTaf,
} from '~/server/metarDetail';

const CACHE_TTL_SEC = 300;
const USER_AGENT = 'LFC-TV clubhouse display';

async function fetchAwc(url: string, accept: string, signal: AbortSignal): Promise<Response> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: accept,
    },
    signal,
  });
  if (!res.ok && res.status !== 204) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
  return res;
}

export const Route = createFileRoute('/api/taf')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const icaoParam = url.searchParams.get('id');
        const latParam = url.searchParams.get('lat');
        const lonParam = url.searchParams.get('lon');

        const hasId = icaoParam !== null && icaoParam.trim() !== '';
        const hasCoords = latParam !== null && lonParam !== null;

        if (hasId && !isValidIcaoId(icaoParam)) {
          return Response.json(
            { error: 'Invalid ICAO station id' },
            { status: 400, headers: { 'Cache-Control': 'no-store' } }
          );
        }

        const lat = hasCoords ? Number(latParam) : NaN;
        const lon = hasCoords ? Number(lonParam) : NaN;
        const validCoords =
          hasCoords &&
          Number.isFinite(lat) &&
          Number.isFinite(lon) &&
          lat >= -90 &&
          lat <= 90 &&
          lon >= -180 &&
          lon <= 180;

        if ((hasCoords && !validCoords) || (!hasId && !validCoords)) {
          return Response.json(
            { error: 'Invalid ICAO id or coordinates' },
            { status: 400, headers: { 'Cache-Control': 'no-store' } }
          );
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error('Request timed out')), 15_000);
        try {
          let icaoId = hasId ? icaoParam!.trim().toUpperCase() : '';
          let text = '';
          let distanceNm: number | null = hasId ? 0 : null;
          let isBorrowed = false;

          if (hasId) {
            const res = await fetchAwc(awcTafUrl(icaoId), 'text/plain', controller.signal);
            text = res.status === 204 ? '' : (await res.text()).replace(/\r\n/g, '\n').trim();
          }

          if (!text && validCoords) {
            const bboxRes = await fetchAwc(
              awcTafBboxUrl(lat, lon, 150),
              'application/json',
              controller.signal
            );
            if (bboxRes.status !== 204) {
              const raw = await bboxRes.text();
              const parsed = raw ? (JSON.parse(raw) as unknown) : [];
              const nearest = selectNearestAwcTaf(parsed, lat, lon, 150);
              if (nearest) {
                icaoId = nearest.icaoId;
                text = nearest.text;
                distanceNm = nearest.distanceNm;
                isBorrowed = !hasId || nearest.icaoId !== icaoParam!.trim().toUpperCase();
              }
            }
          }

          const fetched = Date.now() / 1000;
          return Response.json(
            { icaoId, fetched, text, distanceNm, isBorrowed },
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
