import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createFileRoute } from '@tanstack/react-router';

const INDEX_FILE_PATH = resolve(process.cwd(), 'data/airports-index.json');
const CACHE_CONTROL = 'public, max-age=86400';

let cachedBody: string | null = null;
let cachedMtimeMs = -1;

async function readAirportsIndex(): Promise<string | null> {
  try {
    const info = await stat(INDEX_FILE_PATH);
    if (cachedBody !== null && info.mtimeMs === cachedMtimeMs) {
      return cachedBody;
    }
    const text = await readFile(INDEX_FILE_PATH, 'utf8');
    cachedBody = text;
    cachedMtimeMs = info.mtimeMs;
    return text;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      cachedBody = null;
      cachedMtimeMs = -1;
      return null;
    }
    throw err;
  }
}

export const Route = createFileRoute('/api/airports-index')({
  server: {
    handlers: {
      GET: async () => {
        const body = await readAirportsIndex();
        if (!body) {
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
        return new Response(body, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': CACHE_CONTROL,
          },
        });
      },
      HEAD: async () => {
        const body = await readAirportsIndex();
        return new Response(null, {
          status: body ? 200 : 404,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': body ? CACHE_CONTROL : 'no-store',
          },
        });
      },
    },
  },
});
