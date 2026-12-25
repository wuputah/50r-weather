import { describe, expect, it, vi } from 'vitest';
import {
  CLIENT_FEEDS,
  buildAloftUrl,
  buildGridPointsUrl,
  coordsCacheKey,
  fetchClientFeed,
  isClientEntryFresh,
} from '~/lib/clientWeather';
import { AVIATION_FEEDS, mergeMetarObservations } from '~/server/weatherCache';

describe('server vs client feed split', () => {
  it('keeps non-CORS aviationweather.gov and FAA TFR endpoints on the server', () => {
    expect(Object.keys(AVIATION_FEEDS).sort()).toEqual(['airmet', 'metar', 'sigmet', 'taf', 'tfr']);
    for (const [key, spec] of Object.entries(AVIATION_FEEDS)) {
      if (key === 'tfr') {
        expect(spec.url).toMatch(/^https:\/\/tfr\.faa\.gov\//);
      } else {
        expect(spec.url).toMatch(/^https:\/\/aviationweather\.gov\//);
      }
    }
  });

  it('places NWS grid, IEM radar, and Open-Meteo aloft on the client', () => {
    expect(Object.keys(CLIENT_FEEDS).sort()).toEqual(['aloft', 'grid', 'radar']);
    expect(CLIENT_FEEDS.grid.url).toContain('api.weather.gov');
    expect(CLIENT_FEEDS.radar.url).toContain('mesonet.agron.iastate.edu');
    expect(CLIENT_FEEDS.aloft.url).toContain('api.open-meteo.com');
  });
});

describe('fetchClientFeed', () => {
  it('performs two-step NWS points -> forecastGridData resolution', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ properties: { forecastGridData: 'https://api.weather.gov/gridpoints/EWX/150,82' } }), {
          status: 200,
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ properties: { temperature: { values: [] } } }), { status: 200 })
      );

    const grid = await fetchClientFeed('grid', new AbortController().signal, mockFetch);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(CLIENT_FEEDS.grid.url);
    expect(mockFetch.mock.calls[1]?.[0]).toBe('https://api.weather.gov/gridpoints/EWX/150,82');
    expect(grid.properties?.temperature?.values).toEqual([]);
  });

  it('fetches IEM radar metadata and Open-Meteo aloft directly without custom User-Agent', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ meta: { valid: '2026-12-11T19:00:00Z' } }), { status: 200 })
    );

    const radar = await fetchClientFeed('radar', new AbortController().signal, mockFetch);
    expect(radar.meta?.valid).toBe('2026-12-11T19:00:00Z');
    const headers = mockFetch.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['User-Agent']).toBeUndefined();
    expect(headers.Accept).toBe('application/json');
  });

  it('throws on non-OK upstream response', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' })
    );

    await expect(fetchClientFeed('aloft', new AbortController().signal, mockFetch)).rejects.toThrow('HTTP 502');
  });

  it('parameterizes NWS grid URL by coordinates, rounds to 4 decimals, and caches by rounded key', async () => {
    expect(buildGridPointsUrl(32.8998123, -97.0403456)).toBe(
      'https://api.weather.gov/points/32.8998,-97.0403'
    );
    expect(coordsCacheKey({ lat: 32.8998123, lon: -97.0403456 })).toBe('32.900,-97.040');

    const nowMs = 1_798_240_000_000;
    expect(isClientEntryFresh(undefined, nowMs, 900_000)).toBe(false);
    expect(isClientEntryFresh({ fetched: 0, error: 'HTTP 404' }, nowMs, 900_000)).toBe(false);
    expect(
      isClientEntryFresh({ data: { properties: {} }, fetched: nowMs / 1000 - 300 }, nowMs, 900_000)
    ).toBe(true);
    expect(
      isClientEntryFresh({ data: { properties: {} }, fetched: nowMs / 1000 - 901 }, nowMs, 900_000)
    ).toBe(false);

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            properties: {
              forecastGridData: 'https://api.weather.gov/gridpoints/FWD/79,108',
              timeZone: 'America/Chicago',
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ properties: { temperature: { values: [] } } }), { status: 200 })
      );

    const grid = await fetchClientFeed('grid', new AbortController().signal, mockFetch, {
      lat: 32.8998123,
      lon: -97.0403456,
    });
    expect(mockFetch.mock.calls[0]?.[0]).toBe('https://api.weather.gov/points/32.8998,-97.0403');
    expect(mockFetch.mock.calls[1]?.[0]).toBe('https://api.weather.gov/gridpoints/FWD/79,108');
    expect(grid.timeZone).toBe('America/Chicago');
  });

  it('rejects cleanly on NWS 404 and respects AbortController cancellation', async () => {
    const notFoundFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Not Found', { status: 404, statusText: 'Not Found' }));
    await expect(
      fetchClientFeed('grid', new AbortController().signal, notFoundFetch, { lat: 51.47, lon: -0.45 })
    ).rejects.toThrow('HTTP 404');

    const ac = new AbortController();
    const abortingFetch = vi.fn<typeof fetch>().mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })
    );
    const pending = fetchClientFeed('grid', ac.signal, abortingFetch, { lat: 32.9, lon: -97.0 });
    ac.abort();
    await expect(pending).rejects.toThrow();
  });

  it('parameterizes Open-Meteo aloft URL by coordinates and respects cancellation', async () => {
    const denUrl = buildAloftUrl(39.856123, -104.673789);
    expect(denUrl).toContain('latitude=39.8561&longitude=-104.6738');
    expect(denUrl).toContain('models=gfs_seamless');
    expect(denUrl).toContain('wind_speed_unit=kn');

    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ hourly: { time: ['2026-12-25T23:00'] } }), { status: 200 })
    );
    const aloft = await fetchClientFeed('aloft', new AbortController().signal, mockFetch, {
      lat: 39.856123,
      lon: -104.673789,
    });
    expect(mockFetch.mock.calls[0]?.[0]).toBe(denUrl);
    expect(aloft.hourly?.time).toEqual(['2026-12-25T23:00']);

    const ac = new AbortController();
    const abortingFetch = vi.fn<typeof fetch>().mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })
    );
    const pending = fetchClientFeed('aloft', ac.signal, abortingFetch, { lat: 39.86, lon: -104.67 });
    ac.abort();
    await expect(pending).rejects.toThrow();
  });
});

describe('mergeMetarObservations', () => {
  it('merges primary history with 150 NM bbox observations, deduplicates, and filters > 150 NM', () => {
    const merged = mergeMetarObservations(
      [
        { icaoId: 'KHYI', obsTime: 1000, lat: 29.8936, lon: -97.8647, altim: 1015 },
        { icaoId: 'KACT', obsTime: 1000, lat: 31.6113, lon: -97.2305, altim: 1014 },
        { icaoId: 'KDFW', obsTime: 1000, lat: 32.8998, lon: -97.0403, altim: 1012 },
      ],
      [
        { icaoId: 'KHYI', obsTime: 1000, altim: 1015 },
        { icaoId: 'KHYI', obsTime: 1000 - 10800, lat: 29.8936, lon: -97.8647, altim: 1013 },
      ]
    );

    expect(merged).toHaveLength(3);
    expect(merged.some((m) => m.icaoId === 'KDFW')).toBe(false);
    expect(merged.filter((m) => m.icaoId === 'KHYI')).toHaveLength(2);
    expect(merged.find((m) => m.icaoId === 'KHYI' && m.obsTime === 1000)?.lat).toBe(29.8936);
    expect(merged.some((m) => m.icaoId === 'KACT')).toBe(true);
  });
});
