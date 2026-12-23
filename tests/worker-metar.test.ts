import { describe, expect, it } from 'vitest';
import {
  MIN_METAR_STATIONS,
  mergeWeatherSnapshot,
  parseMetarCsv,
  parseMetarCsvAll,
  parseStationMetaJson,
  parseStationNamesJson,
  validateConusMetarObservations,
  validateMetarObservations,
  type MetarObs,
  type WeatherSnapshotPayload,
} from '../worker/src/metar';

const CSV_HEADER =
  'raw_text,station_id,observation_time,latitude,longitude,temp_c,dewpoint_c,wind_dir_degrees,wind_speed_kt,wind_gust_kt,visibility_statute_mi,altim_in_hg,sea_level_pressure_mb,corrected,auto,auto_station,maintenance_indicator_on,no_signal,lightning_sensor_off,freezing_rain_sensor_off,present_weather_sensor_off,wx_string,sky_cover,cloud_base_ft_agl,sky_cover,cloud_base_ft_agl,sky_cover,cloud_base_ft_agl,sky_cover,cloud_base_ft_agl,flight_category,three_hr_pressure_tendency_mb,maxT_c,minT_c,maxT24hr_c,minT24hr_c,precip_in,pcp3hr_in,pcp6hr_in,pcp24hr_in,snow_in,vert_vis_ft,metar_type,elevation_m';

function makeCsvRow(overrides: {
  raw?: string;
  id: string;
  time: string;
  lat: number;
  lon: number;
  temp?: string;
  dewp?: string;
  wdir?: string;
  wspd?: string;
  wgst?: string;
  vis?: string;
  altim?: string;
  wx?: string;
  sky?: Array<[string, string]>;
  fltCat?: string;
  vv?: string;
}): string {
  const sky = overrides.sky ?? [];
  const raw = overrides.raw ?? `METAR ${overrides.id} 221800Z 18010KT 10SM CLR 20/15 A2968`;
  const cols = [
    `"${raw.replace(/"/g, '""')}"`,
    overrides.id,
    overrides.time,
    String(overrides.lat),
    String(overrides.lon),
    overrides.temp ?? '20',
    overrides.dewp ?? '15',
    overrides.wdir ?? '180',
    overrides.wspd ?? '10',
    overrides.wgst ?? '',
    overrides.vis ?? '10+',
    overrides.altim ?? '29.68',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    overrides.wx ?? '',
    sky[0]?.[0] ?? '',
    sky[0]?.[1] ?? '',
    sky[1]?.[0] ?? '',
    sky[1]?.[1] ?? '',
    sky[2]?.[0] ?? '',
    sky[2]?.[1] ?? '',
    sky[3]?.[0] ?? '',
    sky[3]?.[1] ?? '',
    overrides.fltCat ?? 'VFR',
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
    overrides.vv ?? '',
    'METAR',
    '180',
  ];
  return cols.join(',');
}

function makeFakeObs(count: number, includePrimary = true): MetarObs[] {
  const out: MetarObs[] = [];
  if (includePrimary) {
    out.push({ icaoId: 'KHYI', obsTime: 1_797_347_700, lat: 29.8958, lon: -97.8664 });
  }
  for (let i = out.length; i < count; i++) {
    out.push({ icaoId: `K${String(i).padStart(3, '0')}`, obsTime: 1_797_347_700, lat: 30, lon: -97 });
  }
  return out;
}

describe('worker METAR CSV parser', () => {
  it('filters to 150 NM, keeps newest per station, converts altim, detects VRB and OVX, and attaches names', () => {
    const csv = [
      CSV_HEADER,
      // Older KHYI row (should be replaced by newer one below)
      makeCsvRow({
        id: 'KHYI',
        time: '2026-12-22T17:53:00.000Z',
        lat: 29.8958,
        lon: -97.8664,
        temp: '19',
        fltCat: 'VFR',
      }),
      // Newer KHYI row with VRB wind, OVX vertical visibility fallback, and fractional vis
      makeCsvRow({
        raw: 'SPECI KHYI 221803Z VRB04KT 1.5SM BR OVX003 21/17 A2968',
        id: 'KHYI',
        time: '2026-12-22T18:03:00.000Z',
        lat: 29.8958,
        lon: -97.8664,
        temp: '21',
        dewp: '17',
        wdir: '0',
        wspd: '4',
        vis: '1.5',
        altim: '29.68',
        wx: 'BR',
        sky: [['OVX', '']],
        vv: '3',
        fltCat: 'LIFR',
      }),
      // Distant station outside 150 NM (should be skipped)
      makeCsvRow({
        id: 'KJFK',
        time: '2026-12-22T18:00:00.000Z',
        lat: 40.6413,
        lon: -73.7781,
      }),
      // Nearby station north of 50R
      makeCsvRow({
        id: 'KGTU',
        time: '2026-12-22T17:55:00.000Z',
        lat: 30.6788,
        lon: -97.6794,
        vis: '10+',
        fltCat: 'MVFR',
      }),
    ].join('\n');

    const result = parseMetarCsv(csv, { KHYI: 'San Marcos Muni, TX, US' });
    expect(result.map((r) => r.icaoId).sort()).toEqual(['KGTU', 'KHYI']);

    const khyi = result.find((r) => r.icaoId === 'KHYI')!;
    expect(khyi.name).toBe('San Marcos Muni, TX, US');
    expect(khyi.obsTime).toBe(Math.floor(Date.parse('2026-12-22T18:03:00.000Z') / 1000));
    expect(khyi.wdir).toBe('VRB');
    expect(khyi.wspd).toBe(4);
    expect(khyi.visib).toBe(1.5);
    expect(khyi.altim).toBeCloseTo(1005.1, 1);
    expect(khyi.clouds).toEqual([{ cover: 'OVX', base: 300 }]);
    expect(khyi.wxString).toBe('BR');
    expect(khyi.fltCat).toBe('LIFR');

    const kgtu = result.find((r) => r.icaoId === 'KGTU')!;
    expect(kgtu.visib).toBe('10+');
    expect(kgtu.name).toBeUndefined();
  });

  it('throws on invalid CSV header', () => {
    expect(() => parseMetarCsv('<html>502 Bad Gateway</html>\n')).toThrow('Invalid METAR CSV header');
  });
});

describe('worker METAR sanity checks', () => {
  it('accepts valid snapshots and rejects low count, missing primaries, or sharp drops', () => {
    expect(() => validateMetarObservations(makeFakeObs(90), 91)).not.toThrow();
    expect(() => validateMetarObservations(makeFakeObs(MIN_METAR_STATIONS - 1), 0)).toThrow(
      'min 40'
    );
    expect(() => validateMetarObservations(makeFakeObs(50, false), 0)).toThrow(
      'missing all primary stations'
    );
    expect(() => validateMetarObservations(makeFakeObs(45), 90)).toThrow('dropped from 90 to 45');
  });
});

describe('worker snapshot merge fallback', () => {
  it('preserves previous R2 entry on failure while updating healthy feeds', () => {
    const prev: WeatherSnapshotPayload = {
      metar: { data: [{ icaoId: 'KHYI' }], fetched: 1000 },
      taf: { data: 'OLD TAF', fetched: 900 },
    };

    const merged = mergeWeatherSnapshot(
      prev,
      {
        metar: { status: 'rejected', reason: new Error('METAR sanity check failed') },
        taf: { status: 'fulfilled', value: 'NEW TAF' },
        sigmet: { status: 'fulfilled', value: { type: 'FeatureCollection', features: [] } },
        airmet: { status: 'rejected', reason: new Error('HTTP 502') },
        tfr: { status: 'fulfilled', value: { type: 'FeatureCollection', features: [] } },
      },
      2000
    );

    expect(merged.shouldWrite).toBe(true);
    expect(merged.allFailed).toBe(false);
    expect(merged.fallbacks).toEqual(['metar']);
    expect(merged.snapshot.metar).toEqual({
      data: [{ icaoId: 'KHYI' }],
      fetched: 1000,
      error: 'METAR sanity check failed',
    });
    expect(merged.snapshot.taf).toEqual({ data: 'NEW TAF', fetched: 2000 });
    expect(merged.snapshot.airmet).toEqual({ error: 'HTTP 502', fetched: 0 });
  });

  it('skips writing when all feeds fail and a previous snapshot exists', () => {
    const prev: WeatherSnapshotPayload = {
      metar: { data: [{ icaoId: 'KHYI' }], fetched: 1000 },
    };

    const merged = mergeWeatherSnapshot(
      prev,
      {
        metar: { status: 'rejected', reason: new Error('timeout') },
        taf: { status: 'rejected', reason: new Error('timeout') },
        sigmet: { status: 'rejected', reason: new Error('timeout') },
        airmet: { status: 'rejected', reason: new Error('timeout') },
        tfr: { status: 'rejected', reason: new Error('timeout') },
      },
      2000
    );

    expect(merged.allFailed).toBe(true);
    expect(merged.shouldWrite).toBe(false);
    expect(merged.snapshot.metar?.fetched).toBe(1000);
  });
});

describe('worker stations.cache.json parser', () => {
  it('filters to the METAR bbox plus primaries and skips entries without icaoId', () => {
    const json = JSON.stringify([
      { id: '42019', icaoId: null, site: 'Freeport 60S', lat: 27.913, lon: -95.353, state: '', country: 'US' },
      { id: 'KHYI', icaoId: 'KHYI', site: 'San Marcos Muni', lat: 29.89584, lon: -97.86644, state: 'TX', country: 'US' },
      { id: 'KJFK', icaoId: 'KJFK', site: 'New York/JFK', lat: 40.6413, lon: -73.7781, state: 'NY', country: 'US' },
      { id: 'KGTU', icaoId: 'KGTU', site: 'Georgetown Muni', lat: 30.6788, lon: -97.6794, state: 'TX', country: 'US' },
    ]);

    expect(parseStationNamesJson(json)).toEqual({
      KHYI: 'San Marcos Muni, TX, US',
      KGTU: 'Georgetown Muni, TX, US',
    });
  });

  it('extracts CONUS station metadata including priority and parses local + conus METARs in one pass', () => {
    const metaJson = JSON.stringify([
      { id: 'KDFW', icaoId: 'KDFW', site: 'Dallas/Ft Worth Intl', lat: 32.8998, lon: -97.0403, state: 'TX', country: 'US', priority: 0 },
      { id: 'KHYI', icaoId: 'KHYI', site: 'San Marcos Muni', lat: 29.89584, lon: -97.86644, state: 'TX', country: 'US', priority: 4 },
      { id: 'EGLL', icaoId: 'EGLL', site: 'London Heathrow', lat: 51.47, lon: -0.4543, state: '', country: 'GB', priority: 0 },
    ]);
    const meta = parseStationMetaJson(metaJson);
    expect(meta).toEqual({
      KDFW: { name: 'Dallas/Ft Worth Intl, TX, US', priority: 0 },
      KHYI: { name: 'San Marcos Muni, TX, US', priority: 4 },
    });

    const csv = [
      CSV_HEADER,
      makeCsvRow({ id: 'KHYI', time: '2026-12-22T18:03:00.000Z', lat: 29.8958, lon: -97.8664 }),
      makeCsvRow({ id: 'KDFW', time: '2026-12-22T18:00:00.000Z', lat: 32.8998, lon: -97.0403 }),
      makeCsvRow({ id: 'EGLL', time: '2026-12-22T18:00:00.000Z', lat: 51.47, lon: -0.4543 }),
    ].join('\n');
    const parsed = parseMetarCsvAll(csv, meta);
    expect(parsed.local.map((r) => r.icaoId)).toEqual(['KHYI']);
    expect(parsed.local[0].priority).toBe(4);
    expect(parsed.conus.map((r) => r.icaoId).sort()).toEqual(['KDFW', 'KHYI']);
    expect(parsed.conus.find((r) => r.icaoId === 'KDFW')?.priority).toBe(0);
    expect(() => validateConusMetarObservations(parsed.conus, 0)).toThrow('min 1000');
  });
});
