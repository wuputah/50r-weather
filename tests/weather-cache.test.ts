import { afterEach, describe, expect, it, vi } from 'vitest';
import { AVIATION_FEEDS, fetchServerFeed } from '../src/server/weatherCache';
import type { MetarObservation } from '../src/types/weather';

const SOUTH_OBS: MetarObservation = {
  icaoId: 'KSSF',
  obsTime: 1_797_347_700,
  lat: 29.337,
  lon: -98.471,
  fltCat: 'VFR',
};

const NORTH_OBS: MetarObservation = {
  icaoId: 'KEDC',
  obsTime: 1_797_347_700,
  lat: 30.3975,
  lon: -97.5664,
  fltCat: 'VFR',
};

const PRIMARY_OBS: MetarObservation = {
  icaoId: 'KAUS',
  obsTime: 1_797_347_700,
  lat: 30.1945,
  lon: -97.6699,
  fltCat: 'VFR',
};

describe('server METAR bbox fetch resilience', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('retries once when a METAR bbox returns HTTP 204 and merges both halves', async () => {
    let northCalls = 0;
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('ids=')) {
        return new Response(JSON.stringify([PRIMARY_OBS]), { status: 200 });
      }
      if (url.includes('bbox=27.')) {
        return new Response(JSON.stringify([SOUTH_OBS]), { status: 200 });
      }
      if (url.includes('bbox=29.')) {
        northCalls += 1;
        if (northCalls === 1) {
          return new Response(null, { status: 204 });
        }
        return new Response(JSON.stringify([NORTH_OBS]), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = (await fetchServerFeed(
      'metar',
      AVIATION_FEEDS.metar,
      new AbortController().signal
    )) as MetarObservation[];

    expect(northCalls).toBe(2);
    expect(result.map((r) => r.icaoId).sort()).toEqual(['KAUS', 'KEDC', 'KSSF']);
  });

  it('throws instead of returning partial stations when a METAR bbox stays empty', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('ids=')) {
        return new Response(JSON.stringify([PRIMARY_OBS]), { status: 200 });
      }
      if (url.includes('bbox=27.')) {
        return new Response(JSON.stringify([SOUTH_OBS]), { status: 200 });
      }
      if (url.includes('bbox=29.')) {
        return new Response('[]', { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(
      fetchServerFeed('metar', AVIATION_FEEDS.metar, new AbortController().signal)
    ).rejects.toThrow('Empty METAR response');
  });
});
