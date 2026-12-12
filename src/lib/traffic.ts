import { ADSB_LOW_ALT_LIMIT_FT, FIELD_LAT, FIELD_LON } from '~/config/station';
import { num } from '~/lib/time';
import type {
  RawAdsbAircraft,
  RawAdsbResponse,
  TrafficAircraft,
  TrafficFilterMode,
  TrafficSnapshot,
} from '~/types/traffic';

const MAX_POS_AGE_SEC = 60;
const MAX_EXTRAPOLATION_SEC = 20;
const MIN_EXTRAPOLATION_GS_KT = 25;
const GROUND_ZOOM_THRESHOLD = 10.5;

function cleanText(value: unknown, uppercase = true): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return uppercase ? trimmed.toUpperCase() : trimmed;
}

function normalizeHeading(deg: number): number {
  const mod = ((deg % 360) + 360) % 360;
  return Math.round(mod * 10) / 10;
}

function parseAircraftRecord(raw: RawAdsbAircraft): TrafficAircraft | null {
  const hex = cleanText(raw.hex, false)?.toLowerCase();
  if (!hex) return null;

  if (!num(raw.lat) || !num(raw.lon)) return null;
  if (raw.lat < -90 || raw.lat > 90 || raw.lon < -180 || raw.lon > 180) return null;
  if (raw.lat === 0 && raw.lon === 0) return null;

  const seenPosSec = num(raw.seen_pos)
    ? Math.max(0, raw.seen_pos)
    : num(raw.seen)
      ? Math.max(0, raw.seen)
      : 0;
  if (seenPosSec > MAX_POS_AGE_SEC) return null;

  const onGround = raw.alt_baro === 'ground';
  const altFt = onGround
    ? null
    : num(raw.alt_baro)
      ? Math.round(raw.alt_baro)
      : num(raw.alt_geom)
        ? Math.round(raw.alt_geom)
        : null;

  const flight = cleanText(raw.flight);
  const registration = cleanText(raw.r);
  const callsign = flight || registration || hex.toUpperCase();
  const typeCode = cleanText(raw.t);
  const description = cleanText(raw.desc, false);

  const gsKt = num(raw.gs) && raw.gs >= 0 ? Math.round(raw.gs * 10) / 10 : null;
  const rawTrack = num(raw.track)
    ? raw.track
    : num(raw.true_heading)
      ? raw.true_heading
      : num(raw.mag_heading)
        ? raw.mag_heading
        : null;
  const trackDeg = rawTrack !== null ? normalizeHeading(rawTrack) : null;

  const vertRateFpm = num(raw.baro_rate)
    ? Math.round(raw.baro_rate)
    : num(raw.geom_rate)
      ? Math.round(raw.geom_rate)
      : null;

  return {
    hex,
    callsign,
    registration,
    typeCode,
    description,
    lat: raw.lat,
    lon: raw.lon,
    altFt,
    onGround,
    gsKt,
    trackDeg,
    vertRateFpm,
    squawk: cleanText(raw.squawk),
    category: cleanText(raw.category),
    sourceType: cleanText(raw.type, false),
    seenPosSec: Math.round(seenPosSec * 10) / 10,
  };
}

export function parseAdsbPayload(
  payload: unknown,
  fetchedMs = Date.now(),
  source = 'adsb.fi'
): TrafficSnapshot {
  const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as RawAdsbResponse;
  const rawNow = obj.now;
  const upstreamNowMs = num(rawNow) ? (rawNow > 1e12 ? rawNow : rawNow * 1000) : fetchedMs;

  const rawList = Array.isArray(obj.ac)
    ? obj.ac
    : Array.isArray(obj.aircraft)
      ? obj.aircraft
      : [];

  const byHex = new Map<string, TrafficAircraft>();
  for (const item of rawList) {
    if (typeof item !== 'object' || item === null) continue;
    const parsed = parseAircraftRecord(item as RawAdsbAircraft);
    if (!parsed) continue;
    const prev = byHex.get(parsed.hex);
    if (!prev || parsed.seenPosSec < prev.seenPosSec) {
      byHex.set(parsed.hex, parsed);
    }
  }

  return {
    aircraft: Array.from(byHex.values()),
    fetchedMs,
    upstreamNowMs,
    source,
  };
}

export function extrapolateAircraftPosition(
  ac: Pick<TrafficAircraft, 'lat' | 'lon' | 'onGround' | 'gsKt' | 'trackDeg'>,
  fetchedMs: number,
  nowMs: number
): { lat: number; lon: number } {
  if (ac.onGround || ac.trackDeg === null || ac.gsKt === null || ac.gsKt < MIN_EXTRAPOLATION_GS_KT) {
    return { lat: ac.lat, lon: ac.lon };
  }

  const dtSec = Math.max(0, Math.min(MAX_EXTRAPOLATION_SEC, (nowMs - fetchedMs) / 1000));
  if (dtSec <= 0) {
    return { lat: ac.lat, lon: ac.lon };
  }

  const distNm = (ac.gsKt * dtSec) / 3600;
  const rad = (ac.trackDeg * Math.PI) / 180;
  const dLat = (distNm * Math.cos(rad)) / 60;
  const cosLat = Math.max(0.1, Math.cos((ac.lat * Math.PI) / 180));
  const dLon = (distNm * Math.sin(rad)) / (60 * cosLat);

  return {
    lat: ac.lat + dLat,
    lon: ac.lon + dLon,
  };
}

export function isLowAltitudeAircraft(ac: Pick<TrafficAircraft, 'altFt' | 'onGround'>): boolean {
  return !ac.onGround && (ac.altFt === null || ac.altFt <= ADSB_LOW_ALT_LIMIT_FT);
}

export function filterTrafficAircraft(
  aircraft: readonly TrafficAircraft[],
  mode: TrafficFilterMode,
  zoom: number
): TrafficAircraft[] {
  return aircraft.filter((ac) => {
    if (ac.onGround) {
      return mode === 'all' && zoom >= GROUND_ZOOM_THRESHOLD;
    }
    if (mode === 'low') {
      return ac.altFt === null || ac.altFt <= ADSB_LOW_ALT_LIMIT_FT;
    }
    return true;
  });
}

export function formatAircraftMapLabel(
  ac: Pick<TrafficAircraft, 'typeCode' | 'callsign'>
): string {
  return ac.typeCode || ac.callsign;
}

export function formatAircraftAltitudeTag(
  ac: Pick<TrafficAircraft, 'altFt' | 'onGround' | 'vertRateFpm'>
): string {
  if (ac.onGround) return 'GND';
  if (ac.altFt === null) return '';

  const trend =
    ac.vertRateFpm !== null && ac.vertRateFpm >= 250
      ? '↑'
      : ac.vertRateFpm !== null && ac.vertRateFpm <= -250
        ? '↓'
        : '';

  if (ac.altFt >= 18_000) {
    return `FL${Math.round(ac.altFt / 100)}${trend}`;
  }
  const rounded =
    ac.altFt >= 100 ? Math.round(ac.altFt / 100) * 100 : Math.max(0, Math.round(ac.altFt));
  return `${rounded}${trend}`;
}

export function formatAircraftAltitudeFull(
  ac: Pick<TrafficAircraft, 'altFt' | 'onGround'>
): string {
  if (ac.onGround) return 'On ground';
  if (ac.altFt === null) return 'Alt unknown';
  if (ac.altFt >= 18_000) {
    return `FL${Math.round(ac.altFt / 100)} (${ac.altFt.toLocaleString()} ft)`;
  }
  return `${ac.altFt.toLocaleString()} ft MSL`;
}

export function formatVerticalRate(vertRateFpm: number | null): string {
  if (vertRateFpm === null) return '—';
  if (Math.abs(vertRateFpm) < 100) return 'Level';
  const sign = vertRateFpm > 0 ? '+' : '';
  return `${sign}${vertRateFpm.toLocaleString()} fpm`;
}

interface MockTrackSpec {
  hex: string;
  callsign: string;
  registration?: string;
  typeCode: string;
  description: string;
  baseLat: number;
  baseLon: number;
  altFt: number;
  gsKt: number;
  trackDeg: number;
  vertRateFpm: number;
  squawk: string;
  orbitRadiusNm?: number;
  orbitPeriodSec?: number;
}

const MOCK_FLEET: readonly MockTrackSpec[] = [
  {
    hex: 'a641c2',
    callsign: 'N501LF',
    typeCode: 'C172',
    description: 'Cessna 172S Skyhawk',
    baseLat: FIELD_LAT + 0.018,
    baseLon: FIELD_LON - 0.022,
    altFt: 1500,
    gsKt: 92,
    trackDeg: 182,
    vertRateFpm: 0,
    squawk: '1200',
    orbitRadiusNm: 1.4,
    orbitPeriodSec: 210,
  },
  {
    hex: 'a2489a',
    callsign: 'N247TX',
    typeCode: 'PA28',
    description: 'Piper PA-28 Cherokee',
    baseLat: 29.93,
    baseLon: -97.81,
    altFt: 3400,
    gsKt: 112,
    trackDeg: 78,
    vertRateFpm: 450,
    squawk: '1200',
  },
  {
    hex: 'ab12ef',
    callsign: 'N812SR',
    typeCode: 'SR22',
    description: 'Cirrus SR22',
    baseLat: 29.74,
    baseLon: -97.48,
    altFt: 6500,
    gsKt: 168,
    trackDeg: 315,
    vertRateFpm: 0,
    squawk: '4521',
  },
  {
    hex: 'a3e910',
    callsign: 'SWA1420',
    registration: 'N8612K',
    typeCode: 'B738',
    description: 'Boeing 737-800',
    baseLat: 30.04,
    baseLon: -97.59,
    altFt: 5200,
    gsKt: 218,
    trackDeg: 356,
    vertRateFpm: -1100,
    squawk: '3314',
  },
  {
    hex: 'a58b02',
    callsign: 'N44KA',
    typeCode: 'BE20',
    description: 'Beechcraft King Air 200',
    baseLat: 29.66,
    baseLon: -97.96,
    altFt: 10500,
    gsKt: 245,
    trackDeg: 48,
    vertRateFpm: 700,
    squawk: '2143',
  },
  {
    hex: 'a1023d',
    callsign: 'AAL204',
    registration: 'N945NN',
    typeCode: 'A321',
    description: 'Airbus A321',
    baseLat: 30.22,
    baseLon: -97.92,
    altFt: 36000,
    gsKt: 452,
    trackDeg: 108,
    vertRateFpm: 0,
    squawk: '6210',
  },
  {
    hex: 'ab881c',
    callsign: 'UAL811',
    registration: 'N37522',
    typeCode: 'B739',
    description: 'Boeing 737-900ER',
    baseLat: 29.55,
    baseLon: -97.32,
    altFt: 32000,
    gsKt: 438,
    trackDeg: 282,
    vertRateFpm: 0,
    squawk: '5422',
  },
];

export function getMockTraffic(
  scenarioName: string | null | undefined,
  nowMs = Date.now()
): TrafficSnapshot | null {
  const key = String(scenarioName || '').trim().toLowerCase();
  if (key !== 'ifr' && key !== 'gusty' && key !== 'storm') return null;

  const cycleSec = (nowMs / 1000) % 600;
  const aircraft: TrafficAircraft[] = MOCK_FLEET.map((spec) => {
    if (spec.orbitRadiusNm && spec.orbitPeriodSec) {
      const angle = ((nowMs / 1000) % spec.orbitPeriodSec) / spec.orbitPeriodSec * Math.PI * 2;
      const dLat = (spec.orbitRadiusNm * Math.cos(angle)) / 60;
      const dLon =
        (spec.orbitRadiusNm * Math.sin(angle)) /
        (60 * Math.max(0.1, Math.cos((FIELD_LAT * Math.PI) / 180)));
      const trackDeg = normalizeHeading(((angle + Math.PI / 2) * 180) / Math.PI);
      return {
        hex: spec.hex,
        callsign: spec.callsign,
        registration: spec.registration,
        typeCode: spec.typeCode,
        description: spec.description,
        lat: FIELD_LAT + dLat,
        lon: FIELD_LON + dLon,
        altFt: spec.altFt,
        onGround: false,
        gsKt: spec.gsKt,
        trackDeg,
        vertRateFpm: spec.vertRateFpm,
        squawk: spec.squawk,
        sourceType: 'mock',
        seenPosSec: 0.4,
      };
    }

    // Oscillate smoothly back and forth over a 10-minute deterministic window around base coords
    const offsetSec = cycleSec <= 300 ? cycleSec - 150 : 450 - cycleSec;
    const rad = (spec.trackDeg * Math.PI) / 180;
    const distNm = (spec.gsKt * offsetSec) / 3600;
    const lat = spec.baseLat + (distNm * Math.cos(rad)) / 60;
    const lon =
      spec.baseLon +
      (distNm * Math.sin(rad)) / (60 * Math.max(0.1, Math.cos((spec.baseLat * Math.PI) / 180)));
    const effectiveTrack = cycleSec <= 300 ? spec.trackDeg : normalizeHeading(spec.trackDeg + 180);

    return {
      hex: spec.hex,
      callsign: spec.callsign,
      registration: spec.registration,
      typeCode: spec.typeCode,
      description: spec.description,
      lat,
      lon,
      altFt: spec.altFt,
      onGround: false,
      gsKt: spec.gsKt,
      trackDeg: effectiveTrack,
      vertRateFpm: spec.vertRateFpm,
      squawk: spec.squawk,
      sourceType: 'mock',
      seenPosSec: 0.5,
    };
  });

  return {
    aircraft,
    fetchedMs: nowMs,
    upstreamNowMs: nowMs,
    source: 'mock',
  };
}
