import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AVIATION_FEEDS,
  MIN_METAR_STATIONS,
  fetchServerFeed,
} from '../src/server/weatherCache';
import type { MetarObservation } from '../src/types/weather';

const CSV_HEADER =
  'raw_text,station_id,observation_time,latitude,longitude,temp_c,dewpoint_c,wind_dir_degrees,wind_speed_kt,wind_gust_kt,visibility_statute_mi,altim_in_hg,sea_level_pressure_mb,corrected,auto,auto_station,maintenance_indicator_on,no_signal,lightning_sensor_off,freezing_rain_sensor_off,present_weather_sensor_off,wx_string,sky_cover,cloud_base_ft_agl,sky_cover,cloud_base_ft_agl,sky_cover,cloud_base_ft_agl,sky_cover,cloud_base_ft_agl,flight_category,three_hr_pressure_tendency_mb,maxT_c,minT_c,maxT24hr_c,minT24hr_c,precip_in,pcp3hr_in,pcp6hr_in,pcp24hr_in,snow_in,vert_vis_ft,metar_type,elevation_m';

function makeCsvRow(id: string, lat: number, lon: number): string {
  return [
    `"METAR ${id} 221800Z 18010KT 10SM CLR 20/15 A2968"`,
    id,
    '2026-12-22T18:00:00.000Z',
    String(lat),
    String(lon),
    '20',
    '15',
    '180',
    '10',
    '',
    '10+',
    '29.68',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    'CLR',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    'VFR',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    'METAR',
    '180',
  ].join(',');
}

function makeCsv(stationCount: number, includePrimary = true): string {
  const rows: string[] = [CSV_HEADER];
  let added = 0;
  if (includePrimary) {
    rows.push(makeCsvRow('KHYI', 29.8958, -97.8664));
    added++;
  }
  while (added < stationCount) {
    const id = `K${String(added).padStart(3, '0')}`;
    rows.push(makeCsvRow(id, 29.85, -97.67));
    added++;
  }
  return rows.join('\n');
}

describe('Nitro server METAR CSV fetch resilience', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('retries once when metars.cache.csv returns HTTP 204 and attaches station names', async () => {
    let csvCalls = 0;
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('metars.cache.csv')) {
        csvCalls += 1;
        if (csvCalls === 1) {
          return new Response(null, { status: 204 });
        }
        return new Response(makeCsv(MIN_METAR_STATIONS + 5), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = (await fetchServerFeed(
      'metar',
      AVIATION_FEEDS.metar,
      new AbortController().signal,
      { stationNames: { KHYI: 'San Marcos Muni, TX, US' } }
    )) as MetarObservation[];

    expect(csvCalls).toBe(2);
    expect(result.length).toBe(MIN_METAR_STATIONS + 5);
    expect(result.find((r) => r.icaoId === 'KHYI')?.name).toBe('San Marcos Muni, TX, US');
  });

  it('throws when CSV fails sanity checks (too few stations or sharp drop)', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('metars.cache.csv')) {
        return new Response(makeCsv(10), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(
      fetchServerFeed('metar', AVIATION_FEEDS.metar, new AbortController().signal, {
        stationNames: {},
      })
    ).rejects.toThrow('METAR sanity check failed');
  });

  it('throws when station count drops sharply below previous snapshot', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('metars.cache.csv')) {
        return new Response(makeCsv(45), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(
      fetchServerFeed('metar', AVIATION_FEEDS.metar, new AbortController().signal, {
        prevMetarCount: 90,
        stationNames: {},
      })
    ).rejects.toThrow('dropped from 90 to 45');
  });
});
