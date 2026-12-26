export interface AirportRunwayEnd {
  rwy: number | string;
  headingTrue: number;
  preferredCalm?: boolean;
  lengthFt?: number;
}

export interface AirportRunwayPair {
  le: string;
  leLat: number;
  leLon: number;
  leHdg: number;
  he: string;
  heLat: number;
  heLon: number;
  heHdg: number;
  lengthFt?: number;
  preferredCalm?: string;
}

export interface AirportEntry {
  id: string;
  icaoId?: string;
  faaId?: string;
  name: string;
  lat: number;
  lon: number;
  elevFt?: number;
  hasMetar?: boolean;
  priority?: number;
  metarPriority?: readonly string[];
  runways?: readonly AirportRunwayEnd[];
  runwayPairs?: readonly AirportRunwayPair[];
  timeZone?: string;
  supportsTraffic?: boolean;
}

export interface RadarAirport {
  id: string;
  lat: number;
  lon: number;
  metarId: string;
}

export const FIELD_ID = '50R';
export const FIELD_NAME = 'LOCKHART MUNICIPAL';
export const FIELD_TITLE = '50R · LOCKHART MUNICIPAL · 532\' MSL';
export const FIELD_ELEV_FT = 532;
export const FIELD_LAT = 29.8503;
export const FIELD_LON = -97.6724;
export const LOCAL_TIMEZONE = 'America/Chicago';

export const PRIMARY_METAR_PRIORITY = ['KHYI', 'KAUS', 'KBAZ'] as const;

export const RUNWAY_ENDS: readonly AirportRunwayEnd[] = [
  { rwy: 18, headingTrue: 182, preferredCalm: true, lengthFt: 4001 },
  { rwy: 36, headingTrue: 2, preferredCalm: false, lengthFt: 4001 },
] as const;

export const HOME_RUNWAY_PAIRS: readonly AirportRunwayPair[] = [
  {
    le: '18',
    leLat: 29.8558,
    leLon: -97.6722,
    leHdg: 182,
    he: '36',
    heLat: 29.8448,
    heLon: -97.6726,
    heHdg: 2,
    lengthFt: 4001,
    preferredCalm: '18',
  },
] as const;

export const HOME_AIRPORT: AirportEntry = {
  id: FIELD_ID,
  faaId: FIELD_ID,
  name: 'Lockhart Municipal',
  lat: FIELD_LAT,
  lon: FIELD_LON,
  elevFt: FIELD_ELEV_FT,
  hasMetar: false,
  priority: 0,
  metarPriority: PRIMARY_METAR_PRIORITY,
  runways: RUNWAY_ENDS,
  runwayPairs: HOME_RUNWAY_PAIRS,
  timeZone: LOCAL_TIMEZONE,
  supportsTraffic: true,
};

export const RADAR_AIRPORTS: readonly RadarAirport[] = [
  { id: '50R', lat: 29.8503, lon: -97.6724, metarId: '50R' },
  { id: '84R', lat: 30.0282, lon: -97.167, metarId: '84R' },
  { id: 'KHYI', lat: 29.8936, lon: -97.8647, metarId: 'KHYI' },
  { id: 'KAUS', lat: 30.1945, lon: -97.6699, metarId: 'KAUS' },
  { id: 'KBAZ', lat: 29.7045, lon: -98.0422, metarId: 'KBAZ' },
  { id: 'KEDC', lat: 30.3975, lon: -97.5664, metarId: 'KEDC' },
  { id: 'KGTU', lat: 30.6788, lon: -97.6794, metarId: 'KGTU' },
  { id: 'KSSF', lat: 29.337, lon: -98.471, metarId: 'KSSF' },
  { id: 'KSAT', lat: 29.5337, lon: -98.4698, metarId: 'KSAT' },
  { id: 'T20', lat: 29.5291, lon: -97.4643, metarId: 'KT20' },
  { id: '3T5', lat: 29.908, lon: -96.95, metarId: 'K3T5' },
  { id: 'KGYB', lat: 30.1693, lon: -96.98, metarId: 'KGYB' },
];

export const NO_METAR_AIRPORT_NAMES: Readonly<Record<string, string>> = {
  '50R': 'Lockhart Municipal',
  '84R': 'Smithville Crawford Municipal',
};

export const AWC_URL =
  'https://aviationweather.gov/gfa/?tab=obs&center=29.8503%2C-97.6724&zoom=8&basemap=vfrChart&autoRefresh=5';

export const APP_VERSION = '2.0';
export const DEFAULT_PORT = 8780;

export const ADSB_RADIUS_NM = 30;
export const RADAR_METAR_RADIUS_NM = 150;
export const ADSB_POLL_INTERVAL_MS = 10_000;
export const ADSB_STALE_MS = 45_000;
export const ADSB_LOW_ALT_LIMIT_FT = 12_000;
export const ADSB_DEFAULT_API_URL = `https://opendata.adsb.fi/api/v3/lat/${FIELD_LAT}/lon/${FIELD_LON}/dist/${ADSB_RADIUS_NM}`;

export const ALOFT_PRESSURE_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600] as const;
export const ALOFT_DISPLAY_ALTITUDES = [3000, 6000, 8000, 9000, 10000] as const;

export const BURN_IN_CONFIG = {
  pixelShiftMaxPx: 6,
  pixelShiftIntervalMs: 2 * 60 * 1000,
  sweepIntervalMs: 30 * 60 * 1000,
  sweepDurationMs: 12 * 1000,
  sweepIdleGraceMs: 2 * 60 * 1000,
  sleepStartHour: 22,
  sleepEndHour: 7,
  wakeSnoozeMs: 15 * 60 * 1000,
} as const;
