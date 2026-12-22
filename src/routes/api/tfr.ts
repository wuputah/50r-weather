import { createFileRoute } from '@tanstack/react-router';
import { isValidTfrNotamId, tfrNotamTextUrl, tfrWebDetailUrl } from '~/server/tfrDetail';

export const Route = createFileRoute('/api/tfr')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const rawId = url.searchParams.get('id');
        if (!isValidTfrNotamId(rawId)) {
          return Response.json(
            { error: 'Invalid TFR NOTAM id' },
            { status: 400, headers: { 'Cache-Control': 'no-store' } }
          );
        }

        const notamId = rawId.trim();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error('Request timed out')), 15_000);
        try {
          const res = await fetch(tfrNotamTextUrl(notamId), {
            headers: {
              'User-Agent': 'LFC-TV clubhouse display',
              Accept: 'application/json',
            },
            signal: controller.signal,
          });
          if (!res.ok && res.status !== 204) {
            throw new Error(`HTTP ${res.status} ${res.statusText}`);
          }
          if (res.status === 204) {
            return Response.json(
              { notamId, text: '', url: tfrWebDetailUrl(notamId) },
              { status: 404, headers: { 'Cache-Control': 'no-store' } }
            );
          }

          const payload = (await res.json()) as unknown;
          const entry = Array.isArray(payload)
            ? (payload[0] as Record<string, unknown> | undefined)
            : undefined;
          const text =
            typeof entry?.text === 'string' ? entry.text.replace(/\r\n/g, '\n').trim() : '';

          return Response.json(
            { notamId, text, url: tfrWebDetailUrl(notamId) },
            {
              status: text ? 200 : 404,
              headers: {
                'Cache-Control': text ? 'public, max-age=600' : 'no-store',
              },
            }
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return Response.json(
            { error: msg, notamId, url: tfrWebDetailUrl(notamId) },
            { status: 502, headers: { 'Cache-Control': 'no-store' } }
          );
        } finally {
          clearTimeout(timer);
        }
      },
    },
  },
});
