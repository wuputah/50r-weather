import {
  HOME_AIRPORT,
  NO_METAR_AIRPORT_NAMES,
  RADAR_AIRPORTS,
  type AirportEntry,
} from '~/config/station';
import { distanceNm } from '~/lib/radarMath';
import { num } from '~/lib/time';
import type { MetarObservation, TafEntry } from '~/types/weather';

const METAR_MAX_AGE_SEC = 5400;
const METAR_MAX_FUTURE_SEC = 300;
export const DEFAULT_NEAREST_METAR_MAX_NM = 100;

export interface ResolvedActiveMetar {
  metar: MetarObservation;
  distanceNm: number | null;
  isBorrowed: boolean;
}

export function isHomeAirport(airport: AirportEntry): boolean {
  return airport.id.trim().toUpperCase() === HOME_AIRPORT.id.toUpperCase();
}

function normalizeId(raw: string | undefined): string {
  return raw ? raw.trim().toUpperCase() : '';
}

function isPlaceholderName(name: string | undefined, entry: AirportEntry): boolean {
  const trimmed = name?.trim().toUpperCase() ?? '';
  if (!trimmed) return true;
  return (
    trimmed === normalizeId(entry.id) ||
    trimmed === normalizeId(entry.icaoId) ||
    trimmed === normalizeId(entry.faaId)
  );
}

function mergeAirportEntry(prev: AirportEntry | undefined, next: AirportEntry): AirportEntry {
  if (!prev) return next;
  const keepHomeFields = isHomeAirport(prev) || isHomeAirport(next);
  const name = !isPlaceholderName(prev.name, prev)
    ? prev.name
    : !isPlaceholderName(next.name, next)
      ? next.name
      : prev.name || next.name;
  const base: AirportEntry = {
    id: prev.id || next.id,
    icaoId: prev.icaoId ?? next.icaoId,
    faaId: prev.faaId ?? next.faaId,
    name,
    lat: num(prev.lat) ? prev.lat : next.lat,
    lon: num(prev.lon) ? prev.lon : next.lon,
    elevFt: num(prev.elevFt) ? prev.elevFt : next.elevFt,
    hasMetar: prev.hasMetar === true || next.hasMetar === true ? true : prev.hasMetar ?? next.hasMetar,
    priority:
      num(prev.priority) && num(next.priority)
        ? Math.min(prev.priority, next.priority)
        : num(prev.priority)
          ? prev.priority
          : next.priority,
    metarPriority: prev.metarPriority ?? next.metarPriority,
    runways: prev.runways ?? next.runways,
    runwayPairs: prev.runwayPairs ?? next.runwayPairs,
    timeZone: prev.timeZone ?? next.timeZone,
    supportsTraffic: prev.supportsTraffic ?? next.supportsTraffic,
    publicUse: prev.publicUse ?? next.publicUse,
  };
  if (keepHomeFields) {
    return {
      ...base,
      id: HOME_AIRPORT.id,
      faaId: HOME_AIRPORT.faaId,
      name: HOME_AIRPORT.name,
      lat: HOME_AIRPORT.lat,
      lon: HOME_AIRPORT.lon,
      elevFt: HOME_AIRPORT.elevFt,
      priority: HOME_AIRPORT.priority,
      metarPriority: HOME_AIRPORT.metarPriority,
      runways: HOME_AIRPORT.runways,
      runwayPairs: HOME_AIRPORT.runwayPairs,
      timeZone: HOME_AIRPORT.timeZone,
      supportsTraffic: HOME_AIRPORT.supportsTraffic,
      publicUse: HOME_AIRPORT.publicUse,
    };
  }
  return base;
}

function toAirportFromMetar(obs: MetarObservation): AirportEntry | null {
  const icao = normalizeId(obs.icaoId);
  if (!icao || !num(obs.lat) || !num(obs.lon)) return null;
  const faaId = /^K(?=[A-Z0-9]{3}$)(?=.*\d)/.test(icao) ? icao.slice(1) : undefined;
  return {
    id: icao,
    icaoId: icao,
    ...(faaId ? { faaId } : {}),
    name: obs.name?.trim() || icao,
    lat: obs.lat,
    lon: obs.lon,
    hasMetar: true,
    ...(num(obs.priority) ? { priority: obs.priority } : {}),
  };
}

/**
 * Builds a deduplicated airport index combining HOME_AIRPORT, pinned RADAR_AIRPORTS,
 * any extra static airport directory entries (e.g. `airports-index.json`), and live
 * METAR observations (local + CONUS).
 */
export function buildAirportIndex(
  localMetars: readonly MetarObservation[] = [],
  conusMetars: readonly MetarObservation[] = [],
  extraAirports: readonly AirportEntry[] = []
): AirportEntry[] {
  const byId = new Map<string, AirportEntry>();

  const upsert = (entry: AirportEntry) => {
    const key = normalizeId(entry.icaoId || entry.id);
    if (!key || !num(entry.lat) || !num(entry.lon)) return;
    // Also check existing display id so e.g. 'T20' and 'KT20' unify cleanly
    const altKey = normalizeId(entry.id);
    const existing = byId.get(key) ?? (altKey && altKey !== key ? byId.get(altKey) : undefined);
    const merged = mergeAirportEntry(existing, {
      ...entry,
      id: normalizeId(entry.id) || key,
      ...(entry.icaoId ? { icaoId: normalizeId(entry.icaoId) } : {}),
      ...(entry.faaId ? { faaId: normalizeId(entry.faaId) } : {}),
    });
    if (altKey && altKey !== key) {
      byId.delete(altKey);
    }
    byId.set(key, merged);
  };

  upsert(HOME_AIRPORT);

  for (const r of RADAR_AIRPORTS) {
    const displayId = normalizeId(r.id);
    if (displayId === HOME_AIRPORT.id) continue;
    const isNoMetar = displayId in NO_METAR_AIRPORT_NAMES;
    const metarId = normalizeId(r.metarId);
    upsert({
      id: displayId,
      ...(!isNoMetar && /^[A-Z0-9]{4}$/.test(metarId) ? { icaoId: metarId } : {}),
      ...(displayId.length === 3 ? { faaId: displayId } : {}),
      name: NO_METAR_AIRPORT_NAMES[displayId] ?? '',
      lat: r.lat,
      lon: r.lon,
      hasMetar: !isNoMetar,
    });
  }

  for (const extra of extraAirports) {
    upsert(extra);
  }

  for (const obs of conusMetars) {
    const entry = toAirportFromMetar(obs);
    if (entry) upsert(entry);
  }

  for (const obs of localMetars) {
    const entry = toAirportFromMetar(obs);
    if (entry) upsert(entry);
  }

  return Array.from(byId.values());
}

function getCandidateCodes(airport: AirportEntry): string[] {
  const codes = new Set<string>();
  const add = (raw?: string) => {
    const c = normalizeId(raw);
    if (c) codes.add(c);
  };
  add(airport.id);
  add(airport.icaoId);
  add(airport.faaId);
  const faa = normalizeId(airport.faaId);
  if (faa.length === 3) {
    add(`K${faa}`);
  }
  const id = normalizeId(airport.id);
  if (id.length === 4 && id.startsWith('K')) {
    add(id.slice(1));
  }
  const icao = normalizeId(airport.icaoId);
  if (icao.length === 4 && icao.startsWith('K')) {
    add(icao.slice(1));
  }
  return Array.from(codes);
}

/**
 * Finds an airport in the index by exact ICAO, FAA, or display ID match
 * (case-insensitive, handling US `K`-prefix equivalence like `HYI` ↔ `KHYI`).
 */
export function findAirportByCode(
  index: readonly AirportEntry[],
  code: string | undefined | null
): AirportEntry | undefined {
  const target = normalizeId(code ?? undefined);
  if (!target) return undefined;
  return index.find((airport) => getCandidateCodes(airport).includes(target));
}

/**
 * Case-insensitive, ranked search by ICAO/FAA identifier or airport name.
 */
export function searchAirports(
  index: readonly AirportEntry[],
  query: string,
  limit = 12,
  refCenter: { lat: number; lon: number } = { lat: HOME_AIRPORT.lat, lon: HOME_AIRPORT.lon }
): AirportEntry[] {
  const trimmed = query.trim().toUpperCase();
  if (!trimmed || limit <= 0) return [];

  const matches: Array<{ airport: AirportEntry; rank: number; dist: number }> = [];

  for (const airport of index) {
    const codes = getCandidateCodes(airport);
    const nameUpper = airport.name.toUpperCase();
    let rank = Infinity;

    if (codes.includes(trimmed)) {
      rank = 0;
    } else if (codes.some((c) => c.startsWith(trimmed))) {
      rank = 1;
    } else if (
      nameUpper.startsWith(trimmed) ||
      nameUpper.split(/[\s,/()-]+/).some((w) => w.startsWith(trimmed))
    ) {
      rank = 2;
    } else if (nameUpper.includes(trimmed) || codes.some((c) => c.includes(trimmed))) {
      rank = 3;
    }

    if (rank < Infinity) {
      matches.push({
        airport,
        rank,
        dist: distanceNm(refCenter.lat, refCenter.lon, airport.lat, airport.lon),
      });
    }
  }

  matches.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const priA = num(a.airport.priority) ? a.airport.priority : 9;
    const priB = num(b.airport.priority) ? b.airport.priority : 9;
    if (priA !== priB) return priA - priB;
    const metarA = a.airport.hasMetar ? 0 : 1;
    const metarB = b.airport.hasMetar ? 0 : 1;
    if (metarA !== metarB) return metarA - metarB;
    if (Math.abs(a.dist - b.dist) > 1) return a.dist - b.dist;
    return a.airport.id.localeCompare(b.airport.id);
  });

  return matches.slice(0, limit).map((m) => m.airport);
}

function isFreshObs(obs: MetarObservation, nowSec: number): boolean {
  if (!obs || !obs.icaoId || !num(obs.obsTime)) return false;
  const age = nowSec - obs.obsTime;
  return age >= -METAR_MAX_FUTURE_SEC && age <= METAR_MAX_AGE_SEC;
}

function latestFreshById(
  reports: readonly MetarObservation[],
  icaoId: string,
  nowSec: number
): MetarObservation | undefined {
  const target = normalizeId(icaoId);
  let best: MetarObservation | undefined;
  for (const r of reports) {
    if (!isFreshObs(r, nowSec)) continue;
    if (normalizeId(r.icaoId) !== target) continue;
    if (!best || r.obsTime > best.obsTime) {
      best = r;
    }
  }
  return best;
}

/**
 * Unified METAR resolver used for both HOME_AIRPORT and searched airports:
 * 1. Check `airport.metarPriority` in order (e.g. `['KHYI', 'KAUS', 'KBAZ']` for `50R`).
 * 2. Check exact match on the airport's ICAO / FAA code.
 * 3. Fall back to the nearest fresh reporting METAR within `maxRadiusNm`.
 */
export function resolveActiveMetar(
  airport: AirportEntry,
  reports: readonly MetarObservation[],
  nowSec: number,
  maxRadiusNm = DEFAULT_NEAREST_METAR_MAX_NM
): ResolvedActiveMetar | null {
  const ownCodes = new Set(getCandidateCodes(airport));

  if (airport.metarPriority?.length) {
    for (const id of airport.metarPriority) {
      const obs = latestFreshById(reports, id, nowSec);
      if (obs) {
        const dist =
          num(obs.lat) && num(obs.lon)
            ? distanceNm(airport.lat, airport.lon, obs.lat, obs.lon)
            : null;
        return {
          metar: obs,
          distanceNm: dist,
          isBorrowed: !ownCodes.has(normalizeId(obs.icaoId)),
        };
      }
    }
  }

  for (const code of ownCodes) {
    if (code.length !== 4) continue;
    const obs = latestFreshById(reports, code, nowSec);
    if (obs) {
      return {
        metar: obs,
        distanceNm: 0,
        isBorrowed: false,
      };
    }
  }

  let nearest: MetarObservation | null = null;
  let nearestDist = Infinity;

  for (const obs of reports) {
    if (!isFreshObs(obs, nowSec) || !num(obs.lat) || !num(obs.lon)) continue;
    const dist = distanceNm(airport.lat, airport.lon, obs.lat, obs.lon);
    if (dist > maxRadiusNm) continue;
    if (
      !nearest ||
      dist < nearestDist - 1e-6 ||
      (Math.abs(dist - nearestDist) <= 1e-6 && obs.obsTime > nearest.obsTime)
    ) {
      nearest = obs;
      nearestDist = dist;
    }
  }

  if (!nearest) return null;
  return {
    metar: nearest,
    distanceNm: nearestDist,
    isBorrowed: !ownCodes.has(normalizeId(nearest.icaoId)),
  };
}

/**
 * Distinguishes full METAR observations (from `weather.json` or `/api/metar`) from
 * compact `metars-conus.json` entries that omit temp/dewp/altim/visib/clouds.
 */
export function hasFullMetarObs(obs: MetarObservation | null | undefined): boolean {
  if (!obs) return false;
  return (
    obs.temp !== undefined ||
    obs.dewp !== undefined ||
    obs.altim !== undefined ||
    obs.visib !== undefined ||
    obs.clouds !== undefined
  );
}

/**
 * Merges multiple METAR arrays keyed by `ICAO:obsTime`, preferring full observations
 * over compact `metars-conus.json` entries when timestamps match.
 */
export function mergeMetarObservationsByKey(
  ...lists: ReadonlyArray<readonly MetarObservation[] | undefined>
): MetarObservation[] {
  const byKey = new Map<string, MetarObservation>();
  for (const list of lists) {
    if (!list) continue;
    for (const obs of list) {
      if (!obs || !obs.icaoId || !num(obs.obsTime)) continue;
      const icao = normalizeId(obs.icaoId);
      const key = `${icao}:${obs.obsTime}`;
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, icao === obs.icaoId ? obs : { ...obs, icaoId: icao });
        continue;
      }
      const prevFull = hasFullMetarObs(prev);
      const nextFull = hasFullMetarObs(obs);
      if (nextFull && !prevFull) {
        byKey.set(key, {
          ...obs,
          icaoId: icao,
          name: obs.name ?? prev.name,
          priority: num(obs.priority) ? obs.priority : prev.priority,
        });
      } else if ((!prev.name && obs.name) || (!num(prev.priority) && num(obs.priority))) {
        byKey.set(key, {
          ...prev,
          name: prev.name ?? obs.name,
          priority: num(prev.priority) ? prev.priority : obs.priority,
        });
      }
    }
  }
  return Array.from(byKey.values());
}

export function buildAwcUrlForAirport(airport: AirportEntry, zoom = 8): string {
  const center = encodeURIComponent(`${airport.lat.toFixed(4)},${airport.lon.toFixed(4)}`);
  return `https://aviationweather.gov/gfa/?tab=obs&center=${center}&zoom=${zoom}&basemap=vfrChart&autoRefresh=5`;
}

/**
 * Returns ordered, unique 4-character ICAO candidates to check for a TAF:
 * selected airport first, then the resolved/nearest METAR station as fallback.
 */
export function resolveTafCandidates(
  airport: AirportEntry,
  resolvedMetarIcao?: string | null
): string[] {
  const candidates = new Set<string>();
  const add = (raw?: string | null) => {
    const clean = normalizeId(raw ?? undefined);
    if (/^[A-Z0-9]{4}$/.test(clean)) {
      candidates.add(clean);
    }
  };
  add(airport.icaoId);
  add(airport.id);
  add(resolvedMetarIcao);
  const faa = normalizeId(airport.faaId);
  if (faa.length === 3) {
    add(`K${faa}`);
  }
  return Array.from(candidates);
}

export interface ResolvedActiveTaf {
  icaoId: string;
  text: string;
  distanceNm: number;
  isBorrowed: boolean;
}

/**
 * Resolves the exact TAF for an airport from the preloaded `tafs-conus.json` snapshot,
 * falling back instantly to the closest TAF station within `maxRadiusNm` (default 150 NM).
 */
export function resolveActiveTaf(
  airport: AirportEntry,
  tafs: readonly TafEntry[],
  maxRadiusNm = 150
): ResolvedActiveTaf | null {
  if (!tafs.length) return null;
  const ownCodes = new Set(getCandidateCodes(airport));

  for (const entry of tafs) {
    if (ownCodes.has(normalizeId(entry.icaoId)) && entry.text) {
      return {
        icaoId: entry.icaoId,
        text: entry.text,
        distanceNm: 0,
        isBorrowed: false,
      };
    }
  }

  let best: TafEntry | null = null;
  let bestDist = Infinity;
  for (const entry of tafs) {
    if (!entry.text || !num(entry.lat) || !num(entry.lon)) continue;
    const dist = distanceNm(airport.lat, airport.lon, entry.lat, entry.lon);
    if (dist > maxRadiusNm) continue;
    if (
      !best ||
      dist < bestDist - 1e-6 ||
      (Math.abs(dist - bestDist) <= 1e-6 && entry.issueTime > best.issueTime)
    ) {
      best = entry;
      bestDist = dist;
    }
  }

  if (!best) return null;
  return {
    icaoId: best.icaoId,
    text: best.text,
    distanceNm: Math.round(bestDist * 10) / 10,
    isBorrowed: !ownCodes.has(normalizeId(best.icaoId)),
  };
}
