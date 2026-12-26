import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createFileRoute } from '@tanstack/react-router';

const INDEX_FILE_PATH = resolve(process.cwd(), 'data/airports-index.json');
const CACHE_CONTROL = 'public, max-age=300';

let cachedBody: string | null = null;
let cachedMtimeMs = -1;
let cachedEtag: string | null = null;

async function readAirportsIndex(): Promise<{ body: string; etag: string } | null> {
  try {
    const info = await stat(INDEX_FILE_PATH);
    if (cachedBody !== null && cachedEtag !== null && info.mtimeMs === cachedMtimeMs) {
      return { body: cachedBody, etag: cachedEtag };
    }
    const text = await readFile(INDEX_FILE_PATH, 'utf8');
    const etag = `W/"${Math.floor(info.mtimeMs)}-${info.size}"`;
    cachedBody = text;
    cachedMtimeMs = info.mtimeMs;
    cachedEtag = etag;
    return { body: text, etag };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      cachedBody = null;
      cachedMtimeMs = -1;
      cachedEtag = null;
      return null;
    }
    throw err;
  }
}

export const Route = createFileRoute('/api/airports-index')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const result = await readAirportsIndex();
        if (!result) {
          return Response.json(
            {
              error: 'airports-index.json not found — run `pnpm airports:build`',
            },
            {
              status: 404,
              headers: { 'Cache-Control': 'no-store' },
            }
          );
        }
        const headers = {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': CACHE_CONTROL,
          ETag: result.etag,
        };
        const ifNoneMatch = request.headers.get('If-None-Match');
        if (
          ifNoneMatch &&
          ifNoneMatch.split(',').some((t) => t.trim() === result.etag || t.trim() === '*')
        ) {
          return new Response(null, { status: 304, headers });
        }
        return new Response(result.body, {
          status: 200,
          headers,
        });
      },
      HEAD: async () => {
        const result = await readAirportsIndex();
        return new Response(null, {
          status: result ? 200 : 404,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': result ? CACHE_CONTROL : 'no-store',
            ...(result ? { ETag: result.etag } : {}),
          },
        });
      },
    },
  },
});
