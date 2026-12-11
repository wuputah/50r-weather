import type {
  AdvisoryFeatureCollection,
  AloftData,
  MetarObservation,
  NwsGridData,
  WeatherCache,
} from '~/types/weather';

const INHG_TO_HPA = 1 / 0.02953;
const FT_TO_M = 0.3048;
const SM_TO_M = 1609.344;
const KT_TO_KMH = 1 / 0.539957;

const CENTRAL_TX_RING: number[][] = [
  [-98.3, 29.3],
  [-97.0, 29.3],
  [-97.0, 30.4],
  [-98.3, 30.4],
  [-98.3, 29.3],
];

const STANDARD_HEIGHTS_M: Record<number, number> = {
  1000: 120,
  975: 340,
  950: 560,
  925: 790,
  900: 1020,
  850: 1510,
  800: 2020,
  750: 2560,
  700: 3130,
};

interface MockGridHour {
  ceilFt: number;
  visSm: number;
  wdir: number;
  wspd: number;
  wgst: number | null;
  pop: number;
  thunder: number;
  tempC: number;
}

interface MockScenario {
  primary: {
    ageMin: number;
    temp: number;
    dewp: number;
    altimIn: number;
    trendIn: number;
    wdir: number;
    wspd: number;
    wgst?: number | null;
    visib: number;
    wxString: string;
    clouds: Array<{ cover: string; base: number }>;
    fltCat: string;
    rawOb: string;
  };
  nearby: Array<[string, string, number, number, number | null]>;
  taf: string;
  grid: MockGridHour[];
  aloft: Record<number, [number, number, number]>;
  sigmets: Array<{
    hazard: string;
    severity?: string;
    qualifier?: string;
    base?: string;
    top?: string;
  }>;
  airmets: Array<{
    hazard: string;
    severity?: string;
    qualifier?: string;
    base?: string;
    top?: string;
  }>;
}

function makeGrid(hours: MockGridHour[], nowMs: number): NwsGridData {
  const baseHour = (Math.floor(nowMs / 3600000) + 1) * 3600000;
  const series = (pick: (h: MockGridHour) => number | null) => ({
    values: hours.map((h, i) => ({
      validTime: new Date(baseHour + i * 3600000).toISOString() + '/PT1H',
      value: pick(h),
    })),
  });

  return {
    properties: {
      ceilingHeight: series((h) => (h.ceilFt < 0 ? -1 : Math.round(h.ceilFt * FT_TO_M))),
      visibility: series((h) => Math.round(h.visSm * SM_TO_M)),
      windSpeed: series((h) => Math.round(h.wspd * KT_TO_KMH * 10) / 10),
      windDirection: series((h) => h.wdir),
      windGust: series((h) => (h.wgst ? Math.round(h.wgst * KT_TO_KMH * 10) / 10 : null)),
      probabilityOfPrecipitation: series((h) => h.pop),
      probabilityOfThunder: series((h) => h.thunder),
      temperature: series((h) => h.tempC),
    },
  };
}

function makeAloft(levels: Record<number, [number, number, number]>, nowMs: number): AloftData {
  const baseHour = Math.floor(nowMs / 3600000) * 3600000;
  const offsets = [-1, 0, 1, 2];
  const hourly: AloftData['hourly'] = {
    time: offsets.map((o) => new Date(baseHour + o * 3600000).toISOString().slice(0, 16)),
  };

  for (const [pStr, [wdir, wspd, temp]] of Object.entries(levels)) {
    const p = Number(pStr);
    const z = STANDARD_HEIGHTS_M[p];
    hourly[`geopotential_height_${p}hPa`] = offsets.map(() => z);
    hourly[`wind_direction_${p}hPa`] = offsets.map(() => wdir);
    hourly[`wind_speed_${p}hPa`] = offsets.map(() => wspd);
    hourly[`temperature_${p}hPa`] = offsets.map(() => temp);
  }

  return { hourly };
}

function makeAdvisories(
  kind: 'sigmet' | 'airmet',
  items: MockScenario['sigmets'],
  nowSec: number
): AdvisoryFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: items.map((item) => ({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [CENTRAL_TX_RING],
      },
      properties:
        kind === 'sigmet'
          ? {
              hazard: item.hazard,
              severity: item.severity,
              qualifier: item.qualifier,
              base: item.base,
              top: item.top,
              validTimeFrom: nowSec - 1800,
              validTimeTo: nowSec + 5400,
            }
          : {
              hazard: item.hazard,
              severity: item.severity,
              qualifier: item.qualifier,
              base: item.base,
              top: item.top,
              validTime: nowSec - 900,
            },
    })),
  };
}

function makeMetars(
  primary: MockScenario['primary'],
  nearby: MockScenario['nearby'],
  nowSec: number
): MetarObservation[] {
  const obsTime = nowSec - primary.ageMin * 60;
  const altimHpa = primary.altimIn * INHG_TO_HPA;
  const prevAltimHpa = (primary.altimIn - primary.trendIn) * INHG_TO_HPA;

  const list: MetarObservation[] = [
    {
      icaoId: 'KHYI',
      obsTime,
      temp: primary.temp,
      dewp: primary.dewp,
      altim: altimHpa,
      wdir: primary.wdir,
      wspd: primary.wspd,
      wgst: primary.wgst ?? null,
      visib: primary.visib,
      wxString: primary.wxString,
      clouds: primary.clouds,
      fltCat: primary.fltCat,
      rawOb: primary.rawOb,
    },
    {
      icaoId: 'KHYI',
      obsTime: obsTime - 10800,
      altim: prevAltimHpa,
    },
  ];

  const stamp = new Date(obsTime * 1000);
  const ddhhmm =
    String(stamp.getUTCDate()).padStart(2, '0') +
    String(stamp.getUTCHours()).padStart(2, '0') +
    String(stamp.getUTCMinutes()).padStart(2, '0') +
    'Z';
  const altCode = 'A' + String(Math.round(primary.altimIn * 100)).padStart(4, '0');
  const tempCode =
    `${primary.temp < 0 ? 'M' : ''}${String(Math.abs(primary.temp)).padStart(2, '0')}/` +
    `${primary.dewp < 0 ? 'M' : ''}${String(Math.abs(primary.dewp)).padStart(2, '0')}`;
  const skyForCat: Record<string, string> = {
    LIFR: '1/2SM FG VV003',
    IFR: '2SM -RA BR OVC008',
    MVFR: '4SM BR BKN018',
    VFR: '10SM FEW045',
  };

  for (const [icaoId, fltCat, wdir, wspd, wgst = null] of nearby) {
    const windStr =
      wspd === 0
        ? '00000KT'
        : `${String(wdir || 360).padStart(3, '0')}${String(wspd).padStart(2, '0')}${wgst ? 'G' + String(wgst).padStart(2, '0') : ''}KT`;
    list.push({
      icaoId,
      obsTime: obsTime - 120,
      wdir,
      wspd,
      wgst,
      fltCat,
      rawOb: `METAR ${icaoId} ${ddhhmm} ${windStr} ${skyForCat[fltCat] || '10SM CLR'} ${tempCode} ${altCode} RMK AO2`,
    });
  }

  return list;
}

const SCENARIOS: Record<string, MockScenario> = {
  ifr: {
    primary: {
      ageMin: 6,
      temp: 9,
      dewp: 8,
      altimIn: 29.92,
      trendIn: -0.04,
      wdir: 40,
      wspd: 9,
      visib: 2,
      wxString: '-RA BR',
      clouds: [
        { cover: 'FEW', base: 300 },
        { cover: 'SCT', base: 600 },
        { cover: 'OVC', base: 900 },
      ],
      fltCat: 'IFR',
      rawOb: 'METAR KHYI 092254Z 04009KT 2SM -RA BR FEW003 SCT006 OVC009 09/08 A2992 RMK AO2',
    },
    nearby: [
      ['KAUS', 'IFR', 30, 11, null],
      ['KBAZ', 'LIFR', 50, 7, null],
      ['KEDC', 'IFR', 30, 10, null],
      ['KGTU', 'MVFR', 20, 12, null],
      ['KSSF', 'IFR', 50, 8, null],
      ['KSAT', 'IFR', 40, 10, null],
      ['KT20', 'MVFR', 60, 8, null],
      ['K3T5', 'MVFR', 50, 9, null],
      ['KGYB', 'IFR', 40, 10, null],
    ],
    taf:
      'TAF KAUS 092230Z 0923/1024 04010KT 2SM -RA BR OVC006\n' +
      '  FM100300 03008KT 4SM BR BKN012\n' +
      '  FM101400 01010KT P6SM SCT035',
    grid: [
      { ceilFt: 600, visSm: 2.0, wdir: 40, wspd: 9, wgst: null, pop: 65, thunder: 0, tempC: 9 },
      { ceilFt: 700, visSm: 2.5, wdir: 40, wspd: 9, wgst: null, pop: 55, thunder: 0, tempC: 9 },
      { ceilFt: 1100, visSm: 4.0, wdir: 30, wspd: 8, wgst: null, pop: 30, thunder: 0, tempC: 8 },
      { ceilFt: 1500, visSm: 5.0, wdir: 30, wspd: 8, wgst: null, pop: 20, thunder: 0, tempC: 8 },
      { ceilFt: 2400, visSm: 7.0, wdir: 20, wspd: 9, wgst: null, pop: 10, thunder: 0, tempC: 8 },
      { ceilFt: 3500, visSm: 10.0, wdir: 10, wspd: 10, wgst: null, pop: 5, thunder: 0, tempC: 9 },
      { ceilFt: 4500, visSm: 10.0, wdir: 360, wspd: 9, wgst: null, pop: 5, thunder: 0, tempC: 10 },
    ],
    aloft: {
      1000: [40, 12, 9],
      975: [50, 16, 8],
      950: [70, 20, 7],
      925: [110, 22, 6],
      900: [160, 24, 5],
      850: [220, 28, 2],
      800: [240, 32, -1],
      750: [250, 36, -4],
      700: [260, 40, -7],
    },
    sigmets: [],
    airmets: [{ hazard: 'IFR', base: 'SFC', top: '030' }],
  },

  gusty: {
    primary: {
      ageMin: 5,
      temp: 24,
      dewp: 6,
      altimIn: 29.78,
      trendIn: -0.07,
      wdir: 270,
      wspd: 22,
      wgst: 34,
      visib: 10,
      wxString: '',
      clouds: [{ cover: 'FEW', base: 4500 }],
      fltCat: 'VFR',
      rawOb: 'METAR KHYI 092255Z 27022G34KT 10SM FEW045 24/06 A2978 RMK AO2 PK WND 28035/2249',
    },
    nearby: [
      ['KAUS', 'VFR', 280, 24, 36],
      ['KBAZ', 'VFR', 270, 20, 31],
      ['KEDC', 'VFR', 280, 23, 35],
      ['KGTU', 'VFR', 290, 25, 37],
      ['KSSF', 'VFR', 260, 19, 29],
      ['KSAT', 'VFR', 270, 21, 32],
      ['KT20', 'VFR', 270, 20, 30],
      ['K3T5', 'VFR', 280, 22, 33],
      ['KGYB', 'VFR', 280, 21, 31],
    ],
    taf:
      'TAF KAUS 092230Z 0923/1024 28024G36KT P6SM FEW050\n' +
      '  FM100400 29018G28KT P6SM SKC\n' +
      '  FM101200 31012KT P6SM SKC',
    grid: [
      { ceilFt: -1, visSm: 10, wdir: 270, wspd: 22, wgst: 34, pop: 0, thunder: 0, tempC: 24 },
      { ceilFt: -1, visSm: 10, wdir: 280, wspd: 21, wgst: 32, pop: 0, thunder: 0, tempC: 22 },
      { ceilFt: -1, visSm: 10, wdir: 280, wspd: 19, wgst: 29, pop: 0, thunder: 0, tempC: 20 },
      { ceilFt: -1, visSm: 10, wdir: 290, wspd: 17, wgst: 26, pop: 0, thunder: 0, tempC: 18 },
      { ceilFt: -1, visSm: 10, wdir: 300, wspd: 15, wgst: 23, pop: 0, thunder: 0, tempC: 16 },
      { ceilFt: -1, visSm: 10, wdir: 310, wspd: 13, wgst: null, pop: 0, thunder: 0, tempC: 15 },
      { ceilFt: -1, visSm: 10, wdir: 320, wspd: 11, wgst: null, pop: 0, thunder: 0, tempC: 14 },
    ],
    aloft: {
      1000: [270, 25, 22],
      975: [275, 30, 19],
      950: [280, 34, 17],
      925: [280, 37, 15],
      900: [285, 40, 12],
      850: [290, 44, 8],
      800: [290, 48, 4],
      750: [285, 52, 0],
      700: [280, 56, -4],
    },
    sigmets: [],
    airmets: [{ hazard: 'TURB', severity: 'MOD', base: 'SFC', top: '120' }],
  },

  storm: {
    primary: {
      ageMin: 4,
      temp: 21,
      dewp: 20,
      altimIn: 29.66,
      trendIn: -0.11,
      wdir: 190,
      wspd: 18,
      wgst: 32,
      visib: 1.5,
      wxString: '+TSRA BR',
      clouds: [
        { cover: 'BKN', base: 900 },
        { cover: 'OVC', base: 1800 },
      ],
      fltCat: 'IFR',
      rawOb: 'METAR KHYI 092256Z 19018G32KT 1 1/2SM +TSRA BR BKN009 OVC018CB 21/20 A2966 RMK AO2 LTG DSNT ALQDS',
    },
    nearby: [
      ['KAUS', 'IFR', 200, 21, 38],
      ['KBAZ', 'LIFR', 180, 24, 41],
      ['KEDC', 'MVFR', 170, 16, 28],
      ['KGTU', 'IFR', 210, 19, 34],
      ['KSSF', 'MVFR', 240, 15, 26],
      ['KSAT', 'IFR', 230, 20, 35],
      ['KT20', 'MVFR', 160, 14, 24],
      ['K3T5', 'VFR', 150, 13, 22],
      ['KGYB', 'MVFR', 170, 15, 27],
    ],
    taf:
      'TAF KAUS 092230Z 0923/1024 19018G32KT 3SM TSRA BR BKN012CB OVC025\n' +
      '  TEMPO 0923/1002 22028G42KT 1SM +TSRA BKN008CB\n' +
      '  FM100300 29014KT P6SM SCT040',
    grid: [
      { ceilFt: 900, visSm: 1.5, wdir: 190, wspd: 18, wgst: 32, pop: 85, thunder: 70, tempC: 21 },
      { ceilFt: 1200, visSm: 2.5, wdir: 210, wspd: 20, wgst: 35, pop: 80, thunder: 60, tempC: 20 },
      { ceilFt: 1800, visSm: 4.0, wdir: 240, wspd: 16, wgst: 26, pop: 50, thunder: 30, tempC: 19 },
      { ceilFt: 2800, visSm: 6.0, wdir: 270, wspd: 14, wgst: null, pop: 25, thunder: 10, tempC: 18 },
      { ceilFt: 4500, visSm: 10.0, wdir: 290, wspd: 12, wgst: null, pop: 10, thunder: 0, tempC: 17 },
      { ceilFt: -1, visSm: 10.0, wdir: 300, wspd: 10, wgst: null, pop: 5, thunder: 0, tempC: 16 },
      { ceilFt: -1, visSm: 10.0, wdir: 310, wspd: 9, wgst: null, pop: 0, thunder: 0, tempC: 15 },
    ],
    aloft: {
      1000: [190, 22, 20],
      975: [200, 26, 18],
      950: [210, 30, 17],
      925: [215, 33, 15],
      900: [220, 35, 13],
      850: [230, 38, 10],
      800: [240, 40, 6],
      750: [245, 42, 2],
      700: [250, 45, -2],
    },
    sigmets: [{ hazard: 'CONVECTIVE', severity: 'SEV', qualifier: 'EMBD TS', base: 'SFC', top: 'FL420' }],
    airmets: [{ hazard: 'TURB', severity: 'MOD', base: 'SFC', top: '140' }],
  },
};

export function getMockWeather(name: string | null | undefined, nowMs = Date.now()): WeatherCache | null {
  const scenario = SCENARIOS[String(name || '').trim().toLowerCase()];
  if (!scenario) return null;

  const nowSec = Math.floor(nowMs / 1000);
  const radarValid = new Date(Math.floor((nowMs - 600000) / 300000) * 300000).toISOString();

  return {
    metar: { data: makeMetars(scenario.primary, scenario.nearby, nowSec), fetched: nowSec },
    taf: { data: scenario.taf, fetched: nowSec },
    grid: { data: makeGrid(scenario.grid, nowMs), fetched: nowSec },
    aloft: { data: makeAloft(scenario.aloft, nowMs), fetched: nowSec },
    sigmet: { data: makeAdvisories('sigmet', scenario.sigmets, nowSec), fetched: nowSec },
    airmet: { data: makeAdvisories('airmet', scenario.airmets, nowSec), fetched: nowSec },
    radar: { data: { meta: { valid: radarValid } }, fetched: nowSec },
  };
}
