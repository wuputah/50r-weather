import { describe, expect, it, vi } from 'vitest';
import { CLIENT_FEEDS, fetchClientFeed } from '~/lib/clientWeather';
import { AVIATION_FEEDS } from '~/server/weatherCache';

describe('server vs client feed split', () => {
  it('keeps only aviationweather.gov endpoints on the server', () => {
    expect(Object.keys(AVIATION_FEEDS).sort()).toEqual(['airmet', 'metar', 'sigmet', 'taf']);
    for (const spec of Object.values(AVIATION_FEEDS)) {
      expect(spec.url).toMatch(/^https:\/\/aviationweather\.gov\//);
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
});
