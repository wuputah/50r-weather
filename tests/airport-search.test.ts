import { describe, expect, it } from 'vitest';
import { HOME_AIRPORT, type AirportEntry } from '~/config/station';
import { getAdvisories } from '~/lib/advisories';
import {
  buildAirportIndex,
  buildAwcUrlForAirport,
  findAirportByCode,
  hasFullMetarObs,
  isHomeAirport,
  mergeMetarObservationsByKey,
  resolveActiveMetar,
  searchAirports,
} from '~/lib/airportSearch';
import { computeRunwayCards, densityAltitude, forecastBestRunway, selectActiveRunwayPair } from '~/lib/aviation';
import {
  declutterStations,
  findHoveredTarget,
  layoutStationLabels,
  projectViewport,
} from '~/lib/radarMath';
import { getSolarTimes } from '~/lib/solar';
import { formatHeaderClockParts } from '~/lib/time';
import type { MetarObservation, WeatherCache } from '~/types/weather';

const NOW_MS = Date.parse('2026-12-25T23:00:00Z');
const NOW_SEC = NOW_MS / 1000;

const KDFW_AIRPORT: AirportEntry = {
  id: 'KDFW',
  icaoId: 'KDFW',
  faaId: 'DFW',
  name: 'Dallas/Ft Worth Intl, TX',
  lat: 32.8998,
  lon: -97.0403,
  elevFt: 607,
  hasMetar: true,
  priority: 0,
};

const T82_STRIP: AirportEntry = {
  id: 'T82',
  faaId: 'T82',
  name: 'Gillespie County, TX',
  lat: 30.2433,
  lon: -98.9092,
  elevFt: 1695,
  hasMetar: false,
  priority: 6,
};

function makeMetar(overrides: Partial<MetarObservation> & { icaoId: string }): MetarObservation {
  return {
    obsTime: NOW_SEC - 600,
    lat: 30.0,
    lon: -97.7,
    temp: 20,
    dewp: 10,
    altim: 1013.25,
    wdir: 180,
    wspd: 10,
    visib: '10+',
    fltCat: 'VFR',
    rawOb: `METAR ${overrides.icaoId} 252250Z 18010KT 10SM CLR 20/10 A2992`,
    ...overrides,
  };
}

describe('airportSearch helpers', () => {
  it('identifies HOME_AIRPORT and preserves its rich fields when merging', () => {
    expect(isHomeAirport(HOME_AIRPORT)).toBe(true);
    expect(isHomeAirport(KDFW_AIRPORT)).toBe(false);

    const index = buildAirportIndex(
      [
        makeMetar({
          icaoId: 'KT20',
          lat: 29.5291,
          lon: -97.4643,
          name: 'Gonzales/Roger M Dreyer, TX',
          priority: 5,
        }),
      ],
      [
        makeMetar({
          icaoId: 'KDFW',
          lat: 32.8998,
          lon: -97.0403,
          name: 'Dallas/Ft Worth Intl, TX',
          priority: 0,
        }),
      ],
      [
        {
          id: '50R',
          name: 'Generic 50R Duplicate',
          lat: 29.85,
          lon: -97.67,
        },
        T82_STRIP,
      ]
    );

    const home = index.find((a) => a.id === '50R');
    expect(home).toBeDefined();
    expect(home?.name).toBe('Lockhart Municipal');
    expect(home?.runways?.length).toBe(2);
    expect(home?.supportsTraffic).toBe(true);
    expect(home?.metarPriority).toEqual(HOME_AIRPORT.metarPriority);

    // Unifies RADAR_AIRPORTS 'T20' and METAR 'KT20' into one entry
    const t20Matches = index.filter((a) => a.id === 'T20' || a.icaoId === 'KT20');
    expect(t20Matches).toHaveLength(1);
    expect(t20Matches[0].hasMetar).toBe(true);
    expect(t20Matches[0].priority).toBe(5);
  });

  it('ranks exact ICAO/FAA matches ahead of prefixes, word matches, and substrings', () => {
    const index = buildAirportIndex(
      [
        makeMetar({ icaoId: 'KAUS', lat: 30.1945, lon: -97.6699, name: 'Austin/Bergstrom Intl, TX', priority: 1 }),
        makeMetar({ icaoId: 'KATT', lat: 30.3208, lon: -97.7604, name: 'Austin/Camp Mabry, TX', priority: 4 }),
        makeMetar({ icaoId: 'KHYI', lat: 29.8958, lon: -97.8664, name: 'San Marcos Muni, TX', priority: 4 }),
      ],
      [
        makeMetar({ icaoId: 'KAUN', lat: 38.9548, lon: -121.0816, name: 'Auburn Muni, CA', priority: 5 }),
        makeMetar({ icaoId: 'KDFW', lat: 32.8998, lon: -97.0403, name: 'Dallas/Ft Worth Intl, TX', priority: 0 }),
      ],
      [T82_STRIP]
    );

    expect(searchAirports(index, 'aus').map((a) => a.id)[0]).toBe('KAUS');
    expect(searchAirports(index, 'kdfw').map((a) => a.id)).toEqual(['KDFW']);
    expect(searchAirports(index, 'kau').map((a) => a.id)).toEqual(['KAUS', 'KAUN']);
    expect(searchAirports(index, 'austin').map((a) => a.id)).toEqual(['KAUS', 'KATT']);
    expect(searchAirports(index, 'marcos').map((a) => a.id)).toEqual(['KHYI']);
    expect(searchAirports(index, 't82').map((a) => a.id)).toEqual(['T82']);
    expect(searchAirports(index, '   ')).toEqual([]);

    expect(findAirportByCode(index, 'kdfw')?.id).toBe('KDFW');
    expect(findAirportByCode(index, 'hyi')?.id).toBe('KHYI');
    expect(findAirportByCode(index, '50r')?.id).toBe('50R');
    expect(findAirportByCode(index, 't82')?.id).toBe('T82');
    expect(findAirportByCode(index, 'ZZZZ')).toBeUndefined();
    expect(findAirportByCode(index, '')).toBeUndefined();
  });

  it('resolves METAR uniformly via metarPriority, exact code, and nearest fallback', () => {
    const reports: MetarObservation[] = [
      makeMetar({ icaoId: 'KHYI', lat: 29.8958, lon: -97.8664, obsTime: NOW_SEC - 300 }),
      makeMetar({ icaoId: 'KAUS', lat: 30.1945, lon: -97.6699, obsTime: NOW_SEC - 200 }),
      makeMetar({ icaoId: 'KDFW', lat: 32.8998, lon: -97.0403, obsTime: NOW_SEC - 120 }),
      makeMetar({ icaoId: 'KOLD', lat: 30.2433, lon: -98.9092, obsTime: NOW_SEC - 6000 }), // stale (> 90 min)
      makeMetar({ icaoId: 'KSAT', lat: 29.5337, lon: -98.4698, obsTime: NOW_SEC - 180 }),
    ];

    // Home airport uses metarPriority (KHYI before KAUS)
    const homeRes = resolveActiveMetar(HOME_AIRPORT, reports, NOW_SEC);
    expect(homeRes?.metar.icaoId).toBe('KHYI');
    expect(homeRes?.isBorrowed).toBe(true);
    expect(homeRes?.distanceNm).toBeGreaterThan(5);

    // Exact match for reporting airport
    const dfwRes = resolveActiveMetar(KDFW_AIRPORT, reports, NOW_SEC);
    expect(dfwRes?.metar.icaoId).toBe('KDFW');
    expect(dfwRes?.isBorrowed).toBe(false);
    expect(dfwRes?.distanceNm).toBe(0);

    // Nearest fallback skips stale observation KOLD and picks nearest fresh station (KSAT)
    const t82Res = resolveActiveMetar(T82_STRIP, reports, NOW_SEC);
    expect(t82Res?.metar.icaoId).toBe('KSAT');
    expect(t82Res?.isBorrowed).toBe(true);
    expect(t82Res?.distanceNm).toBeGreaterThan(30);

    // Respects maxRadiusNm cutoff
    const noneRes = resolveActiveMetar(T82_STRIP, reports, NOW_SEC, 10);
    expect(noneRes).toBeNull();
  });

  it('prefers full METAR observations over compact CONUS entries and builds dynamic AWC URLs', () => {
    const compact: MetarObservation = {
      icaoId: 'KDFW',
      obsTime: NOW_SEC - 120,
      lat: 32.8998,
      lon: -97.0403,
      name: 'Dallas/Ft Worth Intl, TX',
      priority: 0,
      wdir: 180,
      wspd: 12,
      fltCat: 'VFR',
      rawOb: 'METAR KDFW 252253Z 18012KT 10SM CLR 15/M09 A3013',
    };
    const full = makeMetar({
      icaoId: 'kdfw',
      obsTime: NOW_SEC - 120,
      lat: 32.8998,
      lon: -97.0403,
      name: undefined,
      temp: 15,
      dewp: -9,
      altim: 1020.4,
      clouds: [{ cover: 'BKN', base: 25000 }],
    });

    expect(hasFullMetarObs(compact)).toBe(false);
    expect(hasFullMetarObs(full)).toBe(true);

    const merged = mergeMetarObservationsByKey([compact], [full]);
    expect(merged).toHaveLength(1);
    expect(merged[0].icaoId).toBe('KDFW');
    expect(merged[0].temp).toBe(15);
    expect(merged[0].clouds).toEqual([{ cover: 'BKN', base: 25000 }]);
    expect(merged[0].name).toBe('Dallas/Ft Worth Intl, TX');
    expect(merged[0].priority).toBe(0);

    expect(buildAwcUrlForAirport(KDFW_AIRPORT, 8)).toBe(
      'https://aviationweather.gov/gfa/?tab=obs&center=32.8998%2C-97.0403&zoom=8&basemap=vfrChart&autoRefresh=5'
    );
  });
});

describe('parameterized aviation, advisories, and solar helpers', () => {
  it('supports optional runways in computeRunwayCards', () => {
    const obs = makeMetar({ icaoId: 'KDFW', wdir: 180, wspd: 10 });
    expect(computeRunwayCards(obs).cards.map((c) => c.rwy)).toEqual([18, 36]);
    expect(computeRunwayCards(obs, []).cards).toEqual([]);
    expect(
      computeRunwayCards(obs, [{ rwy: '17L', headingTrue: 175, lengthFt: 8500 }]).cards.map((c) => c.rwy)
    ).toEqual(['17L']);
  });

  it('selects best-wind runway pair across multi-runway airports and falls back to preferredCalm or longest', () => {
    const khyiPairs = [
      { le: '08', leLat: 29.8918, leLon: -97.8771, leHdg: 87.8, he: '26', heLat: 29.8925, heLon: -97.8571, heHdg: 267.8, lengthFt: 6330 },
      { le: '13', leLat: 29.897, leLon: -97.87, leHdg: 132.9, he: '31', heLat: 29.8866, heLon: -97.8571, heHdg: 312.9, lengthFt: 5601 },
      { le: '17', leLat: 29.9017, leLon: -97.8577, leHdg: 177.9, he: '35', heLat: 29.8874, heLon: -97.8571, heHdg: 357.9, lengthFt: 5214 },
    ];

    // Wind from 140 -> 13/31 wins with favored 13
    const se = selectActiveRunwayPair(khyiPairs, makeMetar({ icaoId: 'KHYI', wdir: 140, wspd: 12 }));
    expect(se?.pair.le).toBe('13');
    expect(se?.favoredRwy).toBe('13');

    // Wind from 270 -> 08/26 wins with favored 26
    const w = selectActiveRunwayPair(khyiPairs, makeMetar({ icaoId: 'KHYI', wdir: 270, wspd: 15 }));
    expect(w?.pair.he).toBe('26');
    expect(w?.favoredRwy).toBe('26');

    // Calm wind without preferredCalm -> longest runway (08/26)
    const calm = selectActiveRunwayPair(khyiPairs, makeMetar({ icaoId: 'KHYI', wdir: 0, wspd: 0 }));
    expect(calm?.pair.le).toBe('08');
    expect(calm?.favoredRwy).toBeNull();
    expect(calm?.preferredRwy).toBeNull();

    // Forecast best runway supports alphanumeric designators
    expect(
      forecastBestRunway(175, 12, [
        { rwy: '08', headingTrue: 88, lengthFt: 6330 },
        { rwy: '17L', headingTrue: 178, lengthFt: 5214 },
        { rwy: '35R', headingTrue: 358, lengthFt: 5214 },
      ])
    ).toBe('17L');
  });

  it('uses provided elevFt in densityAltitude and returns null when elevFt is null', () => {
    const obs = makeMetar({ icaoId: 'KDEN', temp: 20, dewp: 5, altim: 1013.25 });
    const homeDa = densityAltitude(obs);
    const denDa = densityAltitude(obs, 5431);
    expect(homeDa).not.toBeNull();
    expect(denDa).not.toBeNull();
    expect(denDa!).toBeGreaterThan(homeDa! + 4000);
    expect(densityAltitude(obs, null)).toBeNull();
  });

  it('filters advisories around the provided center coordinates', () => {
    const cache: WeatherCache = {
      tfr: {
        fetched: NOW_SEC - 60,
        data: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              id: 'V_TFR_LOC.6/9999',
              geometry: {
                type: 'Polygon',
                coordinates: [
                  [
                    [-97.2, 32.8],
                    [-96.9, 32.8],
                    [-96.9, 33.0],
                    [-97.2, 33.0],
                    [-97.2, 32.8],
                  ],
                ],
              },
              properties: {
                NOTAM_KEY: '6/9999-1-FDC-F',
                LEGAL: 'VIP',
                TITLE: 'DFW Test TFR',
              },
            },
          ],
        },
      },
      sigmet: { fetched: NOW_SEC - 60, data: { type: 'FeatureCollection', features: [] } },
      airmet: { fetched: NOW_SEC - 60, data: { type: 'FeatureCollection', features: [] } },
    };

    expect(getAdvisories(cache, NOW_MS).items).toHaveLength(0);
    const dfwAdvisories = getAdvisories(cache, NOW_MS, { lat: KDFW_AIRPORT.lat, lon: KDFW_AIRPORT.lon });
    expect(dfwAdvisories.items).toHaveLength(1);
    expect(dfwAdvisories.items[0].kind).toBe('TFR');
  });

  it('computes solar times for alternate coordinates and timezone', () => {
    const aus = getSolarTimes(NOW_MS, 0, HOME_AIRPORT.lat, HOME_AIRPORT.lon, 'America/Chicago');
    const lax = getSolarTimes(NOW_MS, 0, 33.9416, -118.4085, 'America/Los_Angeles');
    expect(lax[1].timestampMs).toBeGreaterThan(aus[1].timestampMs);
    expect(lax[1].timeFormatted).not.toBe(aus[1].timeFormatted);

    expect(formatHeaderClockParts(NOW_MS, 'America/Chicago').local).toContain('CST');
    expect(formatHeaderClockParts(NOW_MS, 'America/Los_Angeles').local).toContain('PST');
  });
});

describe('radarMath activeAirport and hideStationIds support', () => {
  const weatherCache: WeatherCache = {
    metar: {
      fetched: NOW_SEC - 60,
      data: [
        makeMetar({ icaoId: 'KHYI', lat: 29.8958, lon: -97.8664 }),
        makeMetar({ icaoId: 'KAUS', lat: 30.1945, lon: -97.6699 }),
      ],
    },
    metarConus: {
      fetched: NOW_SEC - 60,
      data: [
        makeMetar({ icaoId: 'KDFW', lat: 32.8998, lon: -97.0403, priority: 0 }),
        makeMetar({ icaoId: 'KDAL', lat: 32.8471, lon: -96.8518, priority: 1 }),
      ],
    },
  };

  it('hides pinned non-METAR stations when specified and always includes a non-METAR activeAirport', () => {
    const atHome = projectViewport(7, HOME_AIRPORT.lat, HOME_AIRPORT.lon, 800, 600, weatherCache, NOW_MS);
    expect(atHome.stations.some((s) => s.id === '50R')).toBe(true);
    // 84R is no longer pinned; it appears via publicUse zoomed-in dots instead
    expect(atHome.stations.some((s) => s.id === '84R')).toBe(false);

    const atT82 = projectViewport(7, T82_STRIP.lat, T82_STRIP.lon, 800, 600, weatherCache, NOW_MS, {
      activeAirport: T82_STRIP,
      hideStationIds: new Set(['50R']),
    });
    expect(atT82.stations.some((s) => s.id === '50R')).toBe(false);
    const t82Station = atT82.stations.find((s) => s.id === 'T82');
    expect(t82Station).toBeDefined();
    expect(t82Station?.color).toBe('#ffdc83');

    // Even if activeAirport ID is accidentally in hideStationIds, activeAirport remains visible
    const atT82Forced = projectViewport(7, T82_STRIP.lat, T82_STRIP.lon, 800, 600, weatherCache, NOW_MS, {
      activeAirport: T82_STRIP,
      hideStationIds: new Set(['50R', 'T82']),
    });
    expect(atT82Forced.stations.some((s) => s.id === 'T82')).toBe(true);
    expect(atT82Forced.stations.some((s) => s.id === '50R')).toBe(false);

    // Decluttering keeps activeAirport even at low zoom
    const kept = declutterStations(atT82.stations, 800, 600, 4.5, 1, T82_STRIP.id);
    expect(kept.some((s) => s.id === 'T82')).toBe(true);

    // Label layout places activeAirport label even in a cramped viewport
    const layout = layoutStationLabels([t82Station!], 800, 600, 1, undefined, T82_STRIP.id);
    expect(layout.byId.has('T82')).toBe(true);
  });

  it('excludes hidden stations from hover hit-testing', () => {
    const fakeEl = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
        right: 800,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    } as unknown as HTMLElement;

    // Centered directly on 50R (29.8503, -97.6724) -> center pixel is (400, 300)
    const hitWith50R = findHoveredTarget(
      fakeEl,
      400,
      300,
      8,
      HOME_AIRPORT.lat,
      HOME_AIRPORT.lon,
      weatherCache,
      NOW_MS
    );
    expect(hitWith50R?.kind).toBe('station');
    if (hitWith50R?.kind === 'station') {
      expect(hitWith50R.s.id).toBe('50R');
    }

    const hitHidden = findHoveredTarget(
      fakeEl,
      400,
      300,
      8,
      HOME_AIRPORT.lat,
      HOME_AIRPORT.lon,
      weatherCache,
      NOW_MS,
      undefined,
      {
        activeAirport: KDFW_AIRPORT,
        hideStationIds: new Set(['50R']),
      }
    );
    expect(hitHidden).toBeNull();
  });

  it('shows public non-weather fields as yellow dots when zoomed in to ~50 NM, never private fields', () => {
    const publicStrip: AirportEntry = { ...T82_STRIP, publicUse: true };
    const privateStrip: AirportEntry = {
      id: 'XS09',
      faaId: 'XS09',
      name: 'Estates Airpark, TX',
      lat: 30.26,
      lon: -98.89,
      publicUse: false,
    };
    const emptyCache: WeatherCache = {};

    // Zoomed out (~100+ NM half span at zoom 7 on 600px height): hidden
    const zoomedOut = projectViewport(7, 30.2433, -98.9092, 800, 600, emptyCache, NOW_MS, {
      airports: [publicStrip, privateStrip],
    });
    expect(zoomedOut.stations.find((s) => s.id === 'T82')).toBeUndefined();
    expect(zoomedOut.stations.find((s) => s.id === 'XS09')).toBeUndefined();

    // Zoomed in (~25 NM half span at zoom 9 on 600px height): public yellow dot shown, private still hidden
    const zoomedIn = projectViewport(9, 30.2433, -98.9092, 800, 600, emptyCache, NOW_MS, {
      airports: [publicStrip, privateStrip],
    });
    const t82Dot = zoomedIn.stations.find((s) => s.id === 'T82');
    expect(t82Dot).toBeDefined();
    expect(t82Dot?.color).toBe('#ffdc83');
    expect(t82Dot?.isPublicNoMetar).toBe(true);
    expect(zoomedIn.stations.find((s) => s.id === 'XS09')).toBeUndefined();

    // METAR-equipped airport with no fresh report (e.g. KUUU) stays gray (#aab5bf) whether active or inactive
    const kuuu: AirportEntry = {
      id: 'KUUU',
      icaoId: 'KUUU',
      faaId: 'UUU',
      name: 'Newport State Airport, RI',
      lat: 41.5324,
      lon: -71.2815,
      hasMetar: true,
      publicUse: true,
    };
    const kuuuInactive = projectViewport(9, 41.5324, -71.2815, 800, 600, emptyCache, NOW_MS, {
      airports: [kuuu],
    }).stations.find((s) => s.id === 'KUUU');
    expect(kuuuInactive?.color).toBe('#aab5bf');
    expect(kuuuInactive?.hasMetar).toBe(true);

    const kuuuActive = projectViewport(9, 41.5324, -71.2815, 800, 600, emptyCache, NOW_MS, {
      activeAirport: kuuu,
      airports: [kuuu],
    }).stations.find((s) => s.id === 'KUUU');
    expect(kuuuActive?.color).toBe('#aab5bf');
    expect(kuuuActive?.hasMetar).toBe(true);
    expect(kuuuActive?.name).toBe('Newport State Airport, RI');
  });
});
