export type FlightCategory = 'VFR' | 'MVFR' | 'IFR' | 'LIFR' | 'Unknown';

export interface CloudLayer {
  cover: string;
  base: number;
  type?: string;
}

export interface MetarObservation {
  icaoId: string;
  obsTime: number;
  lat?: number | null;
  lon?: number | null;
  name?: string | null;
  priority?: number | null;
  temp?: number | null;
  dewp?: number | null;
  altim?: number | null;
  wdir?: number | 'VRB' | null;
  wspd?: number | null;
  wgst?: number | null;
  visib?: number | string | null;
  wxString?: string | null;
  clouds?: Array<{ cover?: string; base?: number | null; type?: string | null }> | null;
  fltCat?: string | null;
  rawOb?: string | null;
}

export interface NwsSeriesValue {
  validTime: string;
  value: number | null;
}

export interface NwsGridData {
  timeZone?: string;
  properties?: {
    ceilingHeight?: { values?: NwsSeriesValue[] };
    visibility?: { values?: NwsSeriesValue[] };
    windSpeed?: { values?: NwsSeriesValue[] };
    windDirection?: { values?: NwsSeriesValue[] };
    windGust?: { values?: NwsSeriesValue[] };
    probabilityOfPrecipitation?: { values?: NwsSeriesValue[] };
    probabilityOfThunder?: { values?: NwsSeriesValue[] };
    temperature?: { values?: NwsSeriesValue[] };
  };
}

export interface AloftHourlyData {
  time: string[];
  [key: string]: Array<number | null> | string[];
}

export interface AloftData {
  hourly?: AloftHourlyData;
}

export type GeoJsonCoordinates = number[] | number[][] | number[][][] | number[][][][];

export interface GeoJsonFeature {
  type: 'Feature';
  id?: string;
  geometry?: {
    type?: string;
    coordinates?: GeoJsonCoordinates;
  } | null;
  properties?: {
    hazard?: string;
    airSigmetType?: string;
    type?: string;
    severity?: string;
    qualifier?: string;
    base?: string | number | null;
    top?: string | number | null;
    minFt?: string | number | null;
    maxFt?: string | number | null;
    altitudeLow1?: number | null;
    altitudeLow2?: number | null;
    altitudeHi1?: number | null;
    altitudeHi2?: number | null;
    movementDir?: number | null;
    movementSpd?: number | null;
    seriesId?: string | null;
    alphaChar?: string | null;
    icaoId?: string | null;
    rawAirSigmet?: string | null;
    validTimeFrom?: number | string;
    validTimeTo?: number | string;
    validTime?: number | string;
    forecastTime?: number | string;
    GID?: number;
    CNS_LOCATION_ID?: string;
    NOTAM_KEY?: string;
    TITLE?: string;
    LAST_MODIFICATION_DATETIME?: string;
    STATE?: string;
    LEGAL?: string;
    localName?: string;
    issued?: string;
    effective?: string;
    expires?: string;
    lowerAlt?: string;
    upperAlt?: string;
    radiusNm?: number;
  };
}

export interface AdvisoryFeatureCollection {
  type: 'FeatureCollection';
  features: GeoJsonFeature[];
}

export interface RadarMetaData {
  meta?: {
    valid?: string;
  };
}

export interface CacheEntry<T> {
  data?: T;
  fetched: number;
  error?: string;
}

export interface TafEntry {
  icaoId: string;
  lat: number;
  lon: number;
  issueTime: number;
  text: string;
}

export interface WeatherCache {
  metar?: CacheEntry<MetarObservation[]>;
  metarConus?: CacheEntry<MetarObservation[]>;
  taf?: CacheEntry<string>;
  tafConus?: CacheEntry<TafEntry[]>;
  grid?: CacheEntry<NwsGridData>;
  radar?: CacheEntry<RadarMetaData>;
  aloft?: CacheEntry<AloftData>;
  sigmet?: CacheEntry<AdvisoryFeatureCollection>;
  airmet?: CacheEntry<AdvisoryFeatureCollection>;
  tfr?: CacheEntry<AdvisoryFeatureCollection>;
}

export interface WeatherSnapshot {
  cache: WeatherCache;
  nowMs: number;
}
