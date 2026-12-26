import { describe, expect, it } from 'vitest';
import {
  FORECAST_DISPLAY_HOURS,
  FORECAST_LOAD_HOURS,
  buildForecastModel,
  classifyWindSeverity,
  computeAloftRows,
  computeRunwayCards,
  condensationAltitude,
  crosswindColor,
  densityAltitude,
  flightCat,
  forecastBestRunway,
  forecastRowsFromColumns,
  formatWindReadout,
  freezingAltitude,
  loadForecastColumns,
  nextWholeHourMs,
  parseClouds,
  parseReportLines,
  relativeHumidity,
  resolveWeatherTile,
  selectPrimaryMetar,
  trend,
  windReadoutColor,
} from '~/lib/aviation';
import { getMockWeather } from '~/lib/mock';
import { getSolarCountdown, getSolarTimes, isSolarNight } from '~/lib/solar';
import { formatHeaderClockParts } from '~/lib/time';
import {
  classifyWeatherVisual,
  decodeWeather,
  decodeWxToken,
  isSeriousWxToken,
} from '~/lib/wxDecode';
import type { MetarObservation, WeatherCache } from '~/types/weather';

describe('parseClouds & flightCat', () => {
  it('identifies lowest BKN/OVC/VV layer as ceiling', () => {
    const parsed = parseClouds({
      icaoId: 'KHYI',
      obsTime: 1000,
      clouds: [
        { cover: 'SCT', base: 1800 },
        { cover: 'FEW', base: 700 },
        { cover: 'BKN', base: 2400 },
        { cover: 'OVC', base: 4500 },
      ],
    });
    expect(parsed.layers.map((l) => l.base)).toEqual([700, 1800, 2400, 4500]);
    expect(parsed.ceiling).toEqual({ cover: 'BKN', base: 2400, type: '' });
    expect(parsed.status).toBe('');
  });

  it('falls back to rawOb pre-RMK when clouds array is empty', () => {
    const parsed = parseClouds({
      icaoId: 'KHYI',
      obsTime: 1000,
      clouds: [],
      rawOb: 'METAR KHYI 092254Z 18010KT 4SM BR FEW008 BKN015CB RMK AO2 OVC005',
    });
    expect(parsed.layers).toEqual([
      { cover: 'FEW', base: 800, type: '' },
      { cover: 'BKN', base: 1500, type: 'CB' },
    ]);
    expect(parsed.ceiling?.base).toBe(1500);
  });

  it('computes flight categories from visibility and ceiling when fltCat absent', () => {
    expect(flightCat({ icaoId: 'KHYI', obsTime: 0, visib: 0.5, clouds: [{ cover: 'CLR', base: null }] })).toBe('LIFR');
    expect(flightCat({ icaoId: 'KHYI', obsTime: 0, visib: 10, clouds: [{ cover: 'VV', base: 400 }] })).toBe('LIFR');
    expect(flightCat({ icaoId: 'KHYI', obsTime: 0, visib: 2, clouds: [{ cover: 'FEW', base: 4000 }] })).toBe('IFR');
    expect(flightCat({ icaoId: 'KHYI', obsTime: 0, visib: 5, clouds: [{ cover: 'SCT', base: 5000 }] })).toBe('MVFR');
    expect(flightCat({ icaoId: 'KHYI', obsTime: 0, visib: 10, clouds: [{ cover: 'BKN', base: 3500 }] })).toBe('VFR');
  });
});

describe('altitude & pressure trend math', () => {
  it('computes humid virtual-temperature density altitude for 50R', () => {
    const da = densityAltitude({
      icaoId: 'KHYI',
      obsTime: 0,
      altim: 1013.25,
      temp: 15,
      dewp: 15,
    });
    expect(da).toBe(878);

    const dryDa = densityAltitude({
      icaoId: 'KHYI',
      obsTime: 0,
      altim: 1013.25,
      temp: 15,
      dewp: -40,
    });
    expect(dryDa).toBeLessThan(da!);

    const hotDa = densityAltitude({
      icaoId: 'KHYI',
      obsTime: 0,
      altim: 1010,
      temp: 35,
      dewp: 20,
    });
    expect(hotDa).toBeGreaterThan(3000);

    expect(densityAltitude({ icaoId: 'KHYI', obsTime: 0, altim: 700, temp: 20 })).toBeNull();
  });

  it('estimates condensation and freezing altitudes rounded to 100 ft', () => {
    expect(condensationAltitude({ icaoId: 'KHYI', obsTime: 0, temp: 20, dewp: 10 })).toBe(4500);
    expect(condensationAltitude({ icaoId: 'KHYI', obsTime: 0, temp: 10, dewp: 10 })).toBe(532);
    expect(freezingAltitude({ icaoId: 'KHYI', obsTime: 0, temp: 10 })).toBe(5500);
    expect(freezingAltitude({ icaoId: 'KHYI', obsTime: 0, temp: -2 })).toBe(532);
  });

  it('computes relative humidity (%) from temperature and dewpoint', () => {
    expect(relativeHumidity({ icaoId: 'KHYI', obsTime: 0, temp: 20, dewp: 20 })).toBe(100);
    expect(relativeHumidity({ icaoId: 'KHYI', obsTime: 0, temp: 20, dewp: 10 })).toBe(53);
    expect(relativeHumidity({ icaoId: 'KHYI', obsTime: 0, temp: 15, dewp: 20 })).toBe(100);
    expect(relativeHumidity({ icaoId: 'KHYI', obsTime: 0, temp: 20 })).toBeNull();
    expect(relativeHumidity(null)).toBeNull();
  });

  it('computes 3h pressure trend arrows', () => {
    const now = 20_000;
    const base: MetarObservation = { icaoId: 'KHYI', obsTime: now, altim: 1013.25 };
    const reports: MetarObservation[] = [
      base,
      { icaoId: 'KHYI', obsTime: now - 10800, altim: 1011.25 },
    ];
    expect(trend(base, reports)).toContain('↑ +0.06 in 3h');
    expect(trend(base, [base])).toBe(' • Trend unavailable');
  });
});

describe('wind components & primary METAR selection', () => {
  it('selects primary METAR in KHYI -> KAUS -> KBAZ priority order within 90 min', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = nowMs / 1000;
    const cache: WeatherCache = {
      metar: {
        fetched: nowSec,
        data: [
          { icaoId: 'KHYI', obsTime: nowSec - 6000 }, // stale (>90m)
          { icaoId: 'KAUS', obsTime: nowSec - 1200 }, // fresh fallback
          { icaoId: 'KBAZ', obsTime: nowSec - 600 },
        ],
      },
    };
    const { metar } = selectPrimaryMetar(cache, nowMs);
    expect(metar?.icaoId).toBe('KAUS');

    const clock = formatHeaderClockParts(Date.UTC(2026, 11, 12, 3, 48, 0));
    expect(clock.zulu).toBe('0348Z');
    expect(clock.local).toContain('CST');
  });

  it('computes runway 18/36 wind components and calm preference', () => {
    expect(formatWindReadout({ icaoId: 'KHYI', obsTime: 0, wspd: 0, wdir: 0 })).toBe('Calm');
    expect(formatWindReadout({ icaoId: 'KHYI', obsTime: 0, wspd: 12, wdir: 360, wgst: 20 })).toBe('360° 12G20 kt');

    const calm = computeRunwayCards({ icaoId: 'KHYI', obsTime: 0, wspd: 0, wdir: 0 });
    expect(calm.calmOrVariable).toBe(true);
    expect(calm.cards[0]).toMatchObject({ rwy: 18, preferred: true, statusOnly: 'CALM' });
    expect(calm.cards[1]).toMatchObject({ rwy: 36, preferred: false, statusOnly: 'CALM' });

    const head18 = computeRunwayCards({ icaoId: 'KHYI', obsTime: 0, wspd: 10, wdir: 182 });
    expect(head18.cards[0]).toMatchObject({ rwy: 18, favored: true, headwindKt: 10, tailwind: false, crosswindKt: 0 });
    expect(head18.cards[1]).toMatchObject({ rwy: 36, favored: false, headwindKt: 10, tailwind: true, crosswindKt: 0 });

    const mildCross = computeRunwayCards({ icaoId: 'KHYI', obsTime: 0, wspd: 8, wdir: 150 });
    expect(mildCross.cards[0]).toMatchObject({
      rwy: 18,
      favored: true,
      headwindKt: 7,
      tailwind: false,
      crosswindKt: 4,
      crosswindSide: ' · from left',
      crosswindColor: '#a9c2d8',
    });
    expect(mildCross.cards[1]).toMatchObject({
      rwy: 36,
      favored: false,
      headwindKt: 7,
      tailwind: true,
      crosswindKt: 4,
      crosswindSide: ' · from right',
      crosswindColor: '#a9c2d8',
    });

    const strongGustCross = computeRunwayCards({ icaoId: 'KHYI', obsTime: 0, wspd: 14, wdir: 92, wgst: 24 });
    expect(strongGustCross.cards[0]).toMatchObject({
      rwy: 18,
      crosswindColor: '#ff4545',
    });

    expect(crosswindColor(null)).toBe('#8da8bf');
    expect(crosswindColor(10)).toBe('#a9c2d8');
    expect(crosswindColor(15)).toBe('#ffd740');
    expect(crosswindColor(20)).toBe('#ff4545');

    expect(windReadoutColor(null)).toBe('#aab5bf');
    expect(windReadoutColor(8)).toBe('#eef4f9');
    expect(windReadoutColor(15)).toBe('#ffd740');
    expect(windReadoutColor(22)).toBe('#ff5555');

    expect(classifyWindSeverity({ crosswindKt: 2, wspd: 11 })).toBe('low');
    expect(classifyWindSeverity({ crosswindKt: 12, wspd: 15 })).toBe('mid');
    expect(classifyWindSeverity({ crosswindKt: 2, wspd: 10, wgst: 20 })).toBe('mid');
    expect(classifyWindSeverity({ crosswindKt: 2, wspd: 10, wgst: 25 })).toBe('high');
    expect(classifyWindSeverity({ crosswindKt: 2, wspd: 31 })).toBe('high');
    expect(classifyWindSeverity({ crosswindKt: 2, wspd: 20, wgst: 31 })).toBe('high');
    expect(classifyWindSeverity({ crosswindKt: 20, wspd: 20 })).toBe('high');
  });
});

describe('NWS forecast, GFS winds aloft, weather decode, solar', () => {
  it('expands multi-hour NWS ISO-8601 durations into 6 hourly columns', () => {
    const nowMs = Date.UTC(2026, 11, 11, 17, 15, 0);
    const startIso = new Date(Math.ceil(nowMs / 3600000) * 3600000).toISOString();
    const cache: WeatherCache = {
      grid: {
        fetched: nowMs / 1000,
        data: {
          properties: {
            ceilingHeight: { values: [{ validTime: `${startIso}/PT6H`, value: -1 }] },
            visibility: { values: [{ validTime: `${startIso}/PT6H`, value: 16093.44 }] },
            windDirection: { values: [{ validTime: `${startIso}/PT6H`, value: 180 }] },
            windSpeed: { values: [{ validTime: `${startIso}/PT6H`, value: 18.52 }] }, // 10 kt
            windGust: { values: [{ validTime: `${startIso}/PT6H`, value: 37.04 }] }, // 20 kt
            probabilityOfPrecipitation: { values: [{ validTime: `${startIso}/PT6H`, value: 50 }] },
            probabilityOfThunder: { values: [{ validTime: `${startIso}/PT6H`, value: 25 }] },
            temperature: { values: [{ validTime: `${startIso}/PT6H`, value: 22 }] },
          },
        },
      },
    };

    const rows = buildForecastModel(cache, nowMs);
    expect(rows).not.toBeNull();
    expect(rows![1].cells[0]).toEqual({ text: 'VFR', className: 'vfr' });
    expect(rows![2].cells[0]).toEqual({ text: 'None', className: 'vfr' });
    expect(rows![5].cells[0]).toEqual({ text: '10G20', className: undefined });
    expect(rows![6].cells[0]).toEqual({ text: '18', className: undefined });
    expect(rows![7].cells[0]).toEqual({ text: '50%', className: 'precip' });
    expect(rows![8].cells[0]).toEqual({ text: '25%', className: 'thunder' });
  });

  it('picks forecast best runway (18, 36, Calm, or Neither)', () => {
    expect(forecastBestRunway(180, 12)).toBe('18');
    expect(forecastBestRunway(360, 10)).toBe('36');
    expect(forecastBestRunway(180, 0)).toBe('Calm');
    expect(forecastBestRunway(null, 0)).toBe('Calm');
    expect(forecastBestRunway(92, 10)).toBe('Neither');
    expect(forecastBestRunway(272, 10)).toBe('Neither');
    expect(forecastBestRunway(null, 10)).toBe('—');
  });

  it('loads 7 hours of forecast so top-of-hour rollover already has the next 6th hour', () => {
    const fetchNowMs = Date.UTC(2026, 11, 11, 17, 15, 0);
    const startIso = new Date(nextWholeHourMs(fetchNowMs)).toISOString(); // 18:00Z
    const cache: WeatherCache = {
      grid: {
        fetched: fetchNowMs / 1000,
        data: {
          properties: {
            ceilingHeight: { values: [{ validTime: `${startIso}/PT7H`, value: -1 }] },
            visibility: { values: [{ validTime: `${startIso}/PT7H`, value: 16093.44 }] },
            windDirection: { values: [{ validTime: `${startIso}/PT7H`, value: 180 }] },
            windSpeed: { values: [{ validTime: `${startIso}/PT7H`, value: 18.52 }] },
            windGust: { values: [] },
            probabilityOfPrecipitation: { values: [{ validTime: `${startIso}/PT7H`, value: 10 }] },
            probabilityOfThunder: { values: [{ validTime: `${startIso}/PT7H`, value: 0 }] },
            temperature: { values: [{ validTime: `${startIso}/PT7H`, value: 20 }] },
          },
        },
      },
    };

    expect(FORECAST_LOAD_HOURS).toBe(7);
    expect(FORECAST_DISPLAY_HOURS).toBe(6);

    const loaded = loadForecastColumns(cache, fetchNowMs);
    expect(loaded).toHaveLength(7);
    expect(loaded![0].timestampMs).toBe(Date.UTC(2026, 11, 11, 18, 0, 0));
    expect(loaded![6].timestampMs).toBe(Date.UTC(2026, 11, 12, 0, 0, 0));

    // When top of the hour (18:00Z) arrives, next 6 hours shift to 19:00Z..00:00Z from the 7-hour buffer
    const topOfHourMs = Date.UTC(2026, 11, 11, 18, 0, 0);
    const rolledRows = forecastRowsFromColumns(loaded, nextWholeHourMs(topOfHourMs));
    expect(rolledRows).not.toBeNull();
    expect(rolledRows![0].cells).toHaveLength(6);
    expect(rolledRows![2].cells[5]).toEqual({ text: 'None', className: 'vfr' });

    // All mock scenarios also supply 7 hours so top-of-hour rollover stays populated
    for (const scenario of ['lifr', 'ifr', 'mvfr', 'gusty', 'storm'] as const) {
      const mockCache = getMockWeather(scenario, fetchNowMs)!;
      const mockLoaded = loadForecastColumns(mockCache, fetchNowMs);
      expect(mockLoaded).toHaveLength(7);
      const mockRolled = forecastRowsFromColumns(mockLoaded, nextWholeHourMs(topOfHourMs));
      expect(mockRolled?.[1].cells[5].text).not.toBe('—');
    }
  });

  it('interpolates GFS winds aloft using u/v vectors across 350°/010°', () => {
    const nowMs = Date.UTC(2026, 11, 11, 18, 0, 0);
    const timeStr = new Date(nowMs).toISOString().slice(0, 16);
    const cache: WeatherCache = {
      aloft: {
        fetched: nowMs / 1000,
        data: {
          hourly: {
            time: [timeStr],
            geopotential_height_925hPa: [762], // ~2500 ft
            wind_direction_925hPa: [350],
            wind_speed_925hPa: [20],
            temperature_925hPa: [12],
            geopotential_height_900hPa: [1066.8], // ~3500 ft
            wind_direction_900hPa: [10],
            wind_speed_900hPa: [20],
            temperature_900hPa: [10],
          },
        },
      },
    };

    const rows = computeAloftRows(cache, nowMs);
    expect(rows?.[0]).toEqual({
      altitudeFt: 3000,
      dirDeg: 360,
      speedKt: 20,
      tempC: 11,
    });
    expect(rows?.[1].dirDeg).toBeNull();
  });

  it('decodes METAR present weather tokens cleanly', () => {
    expect(decodeWxToken('NSW')).toBe('');
    expect(decodeWxToken('+FC')).toBe('tornado / waterspout');
    expect(decodeWeather('-RA BR')).toBe('Light rain, mist');
    expect(decodeWeather('+TSRA BR')).toBe('Thunderstorm with heavy rain, mist');
    expect(decodeWeather('VCSH')).toBe('Showers in vicinity');
    expect(decodeWeather('FZRA')).toBe('Freezing rain');

    expect(classifyWeatherVisual('+TSRA BR')).toEqual({ icon: 'thunderstorm', serious: true });
    expect(classifyWeatherVisual('+FC FG')).toEqual({ icon: 'tornado', serious: true });
    expect(classifyWeatherVisual('SQ BR')).toEqual({ icon: 'squalls', serious: true });
    expect(classifyWeatherVisual('FZRA BR')).toEqual({ icon: 'freezing', serious: true });
    expect(classifyWeatherVisual('-SN BR')).toEqual({ icon: 'snow', serious: false });
    expect(classifyWeatherVisual('-RA BR')).toEqual({ icon: 'rain', serious: false });
    expect(classifyWeatherVisual('FU HZ')).toEqual({ icon: 'smoke', serious: true });
    expect(classifyWeatherVisual('FG')).toEqual({ icon: 'fog', serious: false });
  });

  it('computes ordered NOAA solar events for 50R', () => {
    const events = getSolarTimes(Date.UTC(2026, 11, 11, 18, 0, 0));
    expect(events.map((e) => e.label)).toEqual(['Dawn', 'Sunrise', 'Sunset', 'Dusk']);
    expect(events[0].timestampMs).toBeLessThan(events[1].timestampMs);
    expect(events[1].timestampMs).toBeLessThan(events[2].timestampMs);
    expect(events[2].timestampMs).toBeLessThan(events[3].timestampMs);
  });

  it('computes solar phase and countdown across day, twilight, and night', () => {
    const sampleDayMs = Date.UTC(2026, 11, 11, 18, 0, 0); // noon CST
    const [dawn, sunrise, sunset, dusk] = getSolarTimes(sampleDayMs, 0);
    const [nextDawn] = getSolarTimes(sampleDayMs, 1);

    const preDawn = getSolarCountdown(dawn.timestampMs - 90 * 60_000);
    expect(preDawn).toMatchObject({
      phaseLabel: 'NIGHT',
      nextEventLabel: 'Dawn',
      tone: 'night',
      countdownText: 'Dawn in 1h 30m',
    });

    const morningTwilight = getSolarCountdown(sunrise.timestampMs - 15 * 60_000);
    expect(morningTwilight).toMatchObject({
      phaseLabel: 'TWILIGHT',
      nextEventLabel: 'Sunrise',
      tone: 'twilight',
      countdownText: 'Sunrise in 15m',
    });

    const midDay = getSolarCountdown(sunset.timestampMs - 120 * 60_000);
    expect(midDay).toMatchObject({
      phaseLabel: 'DAYLIGHT',
      nextEventLabel: 'Sunset',
      tone: 'day',
      countdownText: 'Sunset in 2h',
    });

    const lateDay = getSolarCountdown(sunset.timestampMs - 30 * 60_000);
    expect(lateDay).toMatchObject({
      phaseLabel: 'DAYLIGHT',
      nextEventLabel: 'Sunset',
      tone: 'warning',
      countdownText: 'Sunset in 30m',
    });

    const eveningTwilight = getSolarCountdown(dusk.timestampMs - 10 * 60_000);
    expect(eveningTwilight).toMatchObject({
      phaseLabel: 'TWILIGHT',
      nextEventLabel: 'Dusk',
      tone: 'warning',
      countdownText: 'Dusk in 10m',
    });

    const postDusk = getSolarCountdown(dusk.timestampMs + 60 * 60_000);
    expect(postDusk.phaseLabel).toBe('NIGHT');
    expect(postDusk.nextEventLabel).toBe('Dawn');
    expect(postDusk.tone).toBe('night');
    expect(postDusk.remainingMs).toBe(nextDawn.timestampMs - (dusk.timestampMs + 60 * 60_000));
    expect(postDusk.countdownText).toMatch(/^Dawn in \d+h/);
  });

  it('resolves sky-cover & day/night weather tile icons when no weather is reported', () => {
    const sampleDayMs = Date.UTC(2026, 11, 11, 18, 0, 0); // noon CST
    const [, sunrise, sunset] = getSolarTimes(sampleDayMs, 0);
    const dayMs = sunrise.timestampMs + 2 * 3600_000;
    const nightMs = sunset.timestampMs + 2 * 3600_000;

    expect(isSolarNight(dayMs)).toBe(false);
    expect(isSolarNight(nightMs)).toBe(true);
    expect(resolveWeatherTile(null, parseClouds(null), dayMs)).toBeNull();

    const makeSkyObs = (clouds: MetarObservation['clouds'], wxString = ''): MetarObservation => ({
      icaoId: 'KHYI',
      obsTime: 0,
      clouds,
      wxString,
    });

    const clrObs = makeSkyObs([{ cover: 'CLR' }]);
    expect(resolveWeatherTile(clrObs, parseClouds(clrObs), dayMs)).toEqual({
      codeTag: 'NO WX',
      label: 'Sunny',
      icon: 'clear-day',
      serious: false,
    });
    expect(resolveWeatherTile(clrObs, parseClouds(clrObs), nightMs)).toEqual({
      codeTag: 'NO WX',
      label: 'Clear',
      icon: 'clear-night',
      serious: false,
    });

    const fewObs = makeSkyObs([{ cover: 'FEW', base: 4500 }], 'NSW');
    expect(resolveWeatherTile(fewObs, parseClouds(fewObs), dayMs)).toEqual({
      codeTag: 'NSW',
      label: 'Mostly sunny',
      icon: 'mostly-sunny-day',
      serious: false,
    });
    expect(resolveWeatherTile(fewObs, parseClouds(fewObs), nightMs)).toEqual({
      codeTag: 'NSW',
      label: 'Mostly clear',
      icon: 'mostly-clear-night',
      serious: false,
    });

    const sctObs = makeSkyObs([{ cover: 'FEW', base: 2000 }, { cover: 'SCT', base: 5000 }]);
    expect(resolveWeatherTile(sctObs, parseClouds(sctObs), dayMs)?.icon).toBe('partly-day');
    expect(resolveWeatherTile(sctObs, parseClouds(sctObs), nightMs)?.icon).toBe('partly-night');

    const bknObs = makeSkyObs([{ cover: 'BKN', base: 9000 }]);
    expect(resolveWeatherTile(bknObs, parseClouds(bknObs), dayMs)?.icon).toBe('mostly-cloudy-day');
    expect(resolveWeatherTile(bknObs, parseClouds(bknObs), nightMs)?.icon).toBe('mostly-cloudy-night');

    const ovcObs = makeSkyObs([{ cover: 'SCT', base: 2000 }, { cover: 'OVC', base: 4000 }]);
    expect(resolveWeatherTile(ovcObs, parseClouds(ovcObs), nightMs)).toEqual({
      codeTag: 'NO WX',
      label: 'Overcast',
      icon: 'overcast',
      serious: false,
    });

    const activeObs = makeSkyObs([{ cover: 'BKN', base: 900 }], '+TSRA BR');
    expect(resolveWeatherTile(activeObs, parseClouds(activeObs), nightMs)).toEqual({
      codeTag: '+TSRA BR',
      label: 'Thunderstorm with heavy rain, mist',
      icon: 'thunderstorm',
      serious: true,
    });
  });
});

describe('parseReportLines', () => {
  it('evaluates combined vis + ceiling per line and colors only vis + sky groups', () => {
    const taf = [
      'TAF KAUS 092230Z 0923/1024 04010KT P6SM SCT030 SCT090',
      '  FM100100 04010KT P6SM FEW004 SCT006 OVC035',
      '  FM100300 03008KT 5SM BR BKN012CB OVC025',
      '  TEMPO 1006/1009 1 1/2SM -RA BR BKN008CB',
      '  PROB30 1009/1012 M1/4SM +FZFG VV003',
      '  FM101400 01010KT 3SM SKC RMK BKN005 1SM',
    ].join('\n');

    const lines = parseReportLines(taf);
    expect(lines.map((segs) => segs.map((s) => s.text).join(''))).toEqual(taf.split('\n'));

    const tagged = (lineIdx: number) =>
      lines[lineIdx].filter((s) => s.className).map((s) => [s.text, s.className]);

    expect(tagged(0)).toEqual([['P6SM SCT030 SCT090', 'vfr']]);
    expect(tagged(1)).toEqual([['P6SM FEW004 SCT006 OVC035', 'vfr']]);
    expect(tagged(2)).toEqual([
      ['5SM', 'mvfr'],
      ['BKN012CB OVC025', 'mvfr'],
    ]);
    expect(tagged(3)).toEqual([
      ['1 1/2SM', 'ifr'],
      ['BKN008CB', 'ifr'],
    ]);
    expect(tagged(4)).toEqual([
      ['M1/4SM', 'lifr'],
      ['+FZFG', 'wx-alert'],
      ['VV003', 'lifr'],
    ]);
    expect(tagged(5)).toEqual([['3SM SKC', 'mvfr']]);
  });

  it('uses worst of vis and ceiling across threshold boundaries and handles partial lines', () => {
    const taf = [
      'TAF KAUS 112320Z 1200/1224 18012KT P6SM BKN009',
      '  FM120600 17008KT 3/4SM FG BKN031',
      '  FM121200 19010KT 1SM BR BKN005',
      '  FM121500 20012KT 6SM BKN010',
      '  FM121800 21012KT 2SM BKN030',
      '  FM122100 22010KT CAVOK',
      '  TEMPO 1222/1224 2SM +TSRA',
      '  TEMPO 1300/1302 BKN008CB',
    ].join('\n');

    const lines = parseReportLines(taf);
    const tagged = (i: number) => lines[i].filter((s) => s.className).map((s) => [s.text, s.className]);

    expect(tagged(0)).toEqual([['P6SM BKN009', 'ifr']]);
    expect(tagged(1)).toEqual([
      ['3/4SM', 'lifr'],
      ['BKN031', 'lifr'],
    ]);
    expect(tagged(2)).toEqual([
      ['1SM', 'ifr'],
      ['BKN005', 'ifr'],
    ]);
    expect(tagged(3)).toEqual([['6SM BKN010', 'mvfr']]);
    expect(tagged(4)).toEqual([['2SM BKN030', 'ifr']]);
    expect(tagged(5)).toEqual([['CAVOK', 'vfr']]);
    expect(tagged(6)).toEqual([
      ['2SM', 'ifr'],
      ['+TSRA', 'wx-alert'],
    ]);
    expect(tagged(7)).toEqual([['BKN008CB', 'ifr']]);
  });

  it('parses mock scenario METARs and TAFs cleanly without coloring RMK or RVR', () => {
    const nowMs = Date.UTC(2026, 11, 11, 18, 0, 0);
    const storm = getMockWeather('storm', nowMs)!;
    const stormMetar = storm.metar!.data![0].rawOb!;
    const stormTaf = storm.taf!.data as string;

    const metarLines = parseReportLines(stormMetar);
    expect(metarLines).toHaveLength(1);
    expect(metarLines[0].filter((s) => s.className)).toEqual([
      { text: '1 1/2SM', className: 'ifr' },
      { text: '+TSRA BR', className: 'wx-alert' },
      { text: 'BKN009 OVC018CB', className: 'ifr' },
    ]);

    const gustyMetar = getMockWeather('gusty', nowMs)!.metar!.data![0].rawOb!;
    expect(parseReportLines(gustyMetar)[0].filter((s) => s.className)).toEqual([
      { text: '10SM FEW045', className: 'vfr' },
    ]);

    const lifrMetar = getMockWeather('lifr', nowMs)!.metar!.data![0].rawOb!;
    expect(parseReportLines(lifrMetar)[0].filter((s) => s.className)).toEqual([
      { text: '1/2SM', className: 'lifr' },
      { text: 'VV002', className: 'lifr' },
    ]);

    const mvfrMetar = getMockWeather('mvfr', nowMs)!.metar!.data![0].rawOb!;
    expect(parseReportLines(mvfrMetar)[0].filter((s) => s.className)).toEqual([
      { text: '4SM', className: 'mvfr' },
      { text: 'FEW011 BKN018 OVC026', className: 'mvfr' },
    ]);

    const rvrMetar =
      'SPECI KAUS 120153Z AUTO 18015KT 170V230 1/2SM R17L/2400FT FG VV003 08/08 A3001 RMK AO2 TWR VIS 2SM BKN008';
    expect(parseReportLines(rvrMetar)[0].filter((s) => s.className)).toEqual([
      { text: '1/2SM', className: 'lifr' },
      { text: 'VV003', className: 'lifr' },
    ]);

    const stormLines = parseReportLines(stormTaf);
    expect(stormLines).toHaveLength(3);
    expect(stormLines[0].filter((s) => s.className)).toEqual([
      { text: '3SM', className: 'mvfr' },
      { text: 'TSRA BR', className: 'wx-alert' },
      { text: 'BKN012CB OVC025', className: 'mvfr' },
    ]);
    expect(stormLines[1].filter((s) => s.className)).toEqual([
      { text: '1SM', className: 'ifr' },
      { text: '+TSRA', className: 'wx-alert' },
      { text: 'BKN008CB', className: 'ifr' },
    ]);
    expect(stormLines[2].filter((s) => s.className)).toEqual([
      { text: 'P6SM SCT040', className: 'vfr' },
    ]);
  });

  it('highlights serious present-weather sections (e.g. -TSRA BR, FU, FC) and wind shear (WS)', () => {
    for (const serious of ['-TSRA', 'TS', 'VCTS', 'FU', 'FC', '+FC', 'VA', 'GR', 'SQ', 'FZRA', '+RA']) {
      expect(isSeriousWxToken(serious)).toBe(true);
    }
    for (const mild of ['-RA', 'BR', 'FG', 'HZ', '-DZ', 'NSW', 'RMK']) {
      expect(isSeriousWxToken(mild)).toBe(false);
    }

    const report = [
      'METAR KAUS 120253Z 19015KT 2SM -TSRA BR BKN012 RMK AO2 +FC WS020/19040KT',
      '  FM120900 16005KT P6SM SCT030 WS020/19040KT',
      '  TEMPO 1212/1215 3SM FU HZ SCT025',
      '  BECMG 1216/1218 5SM +FC FG BKN015',
      '  BECMG 1220/1222 WS015/VRB25G40KT',
    ].join('\n');

    const lines = parseReportLines(report);
    expect(lines.map((segs) => segs.map((s) => s.text).join(''))).toEqual(report.split('\n'));

    const tagged = (i: number) => lines[i].filter((s) => s.className).map((s) => [s.text, s.className]);

    expect(tagged(0)).toEqual([
      ['2SM', 'ifr'],
      ['-TSRA BR', 'wx-alert'],
      ['BKN012', 'ifr'],
    ]);
    expect(tagged(1)).toEqual([
      ['P6SM SCT030', 'vfr'],
      ['WS020/19040KT', 'wx-alert'],
    ]);
    expect(tagged(2)).toEqual([
      ['3SM', 'mvfr'],
      ['FU HZ', 'wx-alert'],
      ['SCT025', 'mvfr'],
    ]);
    expect(tagged(3)).toEqual([
      ['5SM', 'mvfr'],
      ['+FC FG', 'wx-alert'],
      ['BKN015', 'mvfr'],
    ]);
    expect(tagged(4)).toEqual([['WS015/VRB25G40KT', 'wx-alert']]);
  });

  it('inserts indented line breaks for single-line TAFs and keeps PROBxx TEMPO together', () => {
    const oneLine =
      'TAF KAUS 260058Z 2601/2706 18010KT P6SM SKC FM260500 19007KT P6SM SKC BECMG 2610/2612 3SM BR BKN015 TEMPO 2614/2616 1SM RA OVC008 PROB30 TEMPO 2618/2620 1/2SM +TSRA VV003';
    const lines = parseReportLines(oneLine);
    expect(lines.map((segs) => segs.map((s) => s.text).join(''))).toEqual([
      'TAF KAUS 260058Z 2601/2706 18010KT P6SM SKC',
      '  FM260500 19007KT P6SM SKC',
      '  BECMG 2610/2612 3SM BR BKN015',
      '  TEMPO 2614/2616 1SM RA OVC008',
      '  PROB30 TEMPO 2618/2620 1/2SM +TSRA VV003',
    ]);
    // Per-line flight category stays isolated per period
    expect(lines[0].filter((s) => s.className).map((s) => s.className)).toEqual(['vfr']);
    expect(lines[2].filter((s) => s.className).map((s) => s.className)).toEqual(['mvfr', 'mvfr']);
    expect(lines[3].filter((s) => s.className).map((s) => s.className)).toEqual(['ifr', 'ifr']);
  });
});
