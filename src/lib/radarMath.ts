import {
  ADSB_STALE_MS,
  FIELD_LAT,
  FIELD_LON,
  HOME_AIRPORT,
  NO_METAR_AIRPORT_NAMES,
  PRIMARY_METAR_PRIORITY,
  RADAR_AIRPORTS,
  RADAR_METAR_RADIUS_NM,
  type AirportEntry,
} from '~/config/station';

export interface RadarAirportViewOptions {
  activeAirport?: AirportEntry;
  hideStationIds?: ReadonlySet<string>;
  airports?: readonly AirportEntry[];
}

export const PUBLIC_NO_METAR_MAX_RADIUS_NM = 65;

export function viewportHalfSpanNm(
  world: number,
  centerLat: number,
  viewportW: number,
  viewportH: number
): number {
  const minDim = Math.min(viewportW, viewportH);
  if (minDim <= 0 || world <= 0) return Infinity;
  const pxPerNm = world / (21600 * Math.max(0.1, Math.cos((centerLat * Math.PI) / 180)));
  return minDim / 2 / pxPerNm;
}
import { getActiveSigmets, getActiveTfrs, type ActiveSigmet, type ActiveTfr } from '~/lib/advisories';
import { flightCat } from '~/lib/aviation';
import { fresh, num } from '~/lib/time';
import {
  extrapolateAircraftPosition,
  filterTrafficAircraft,
  formatAircraftAltitudeTag,
  formatAircraftMapLabel,
  isLowAltitudeAircraft,
} from '~/lib/traffic';
import type { TrafficAircraft, TrafficFilterMode, TrafficSnapshot } from '~/types/traffic';
import type { FlightCategory, MetarObservation, WeatherCache } from '~/types/weather';

const BARB_COLOR = '#ffffff';
const GUST_COLOR = '#ff4545';
const BARB_OUTLINE = '#081827';

export interface BarbFeather {
  type: 'pennant' | 'full' | 'half' | 'split';
  color: string;
}

export function buildBarbFeathers(
  wspd: number,
  wgst?: number | null
): { feathers: BarbFeather[]; insetSingleHalf: boolean } {
  const sRounded = Math.round(wspd / 5) * 5;
  const gRounded = num(wgst) && wgst > wspd ? Math.round(wgst / 5) * 5 : sRounded;

  const sFifties = Math.floor(sRounded / 50);
  const sTens = Math.floor((sRounded % 50) / 10);
  const sFives = Math.floor((sRounded % 10) / 5);

  const gFifties = Math.floor(gRounded / 50);
  const gTens = Math.floor((gRounded % 50) / 10);
  const gFives = Math.floor((gRounded % 10) / 5);

  const feathers: BarbFeather[] = [];
  if (gRounded <= sRounded) {
    for (let i = 0; i < sFifties; i++) feathers.push({ type: 'pennant', color: BARB_COLOR });
    for (let i = 0; i < sTens; i++) feathers.push({ type: 'full', color: BARB_COLOR });
    if (sFives) feathers.push({ type: 'half', color: BARB_COLOR });
  } else if (gFifties === sFifties) {
    for (let i = 0; i < sFifties; i++) feathers.push({ type: 'pennant', color: BARB_COLOR });
    for (let i = 0; i < sTens; i++) feathers.push({ type: 'full', color: BARB_COLOR });
    if (sFives && !gFives) {
      feathers.push({ type: 'split', color: GUST_COLOR });
      for (let i = 0; i < gTens - sTens - 1; i++) feathers.push({ type: 'full', color: GUST_COLOR });
    } else {
      for (let i = 0; i < gTens - sTens; i++) feathers.push({ type: 'full', color: GUST_COLOR });
      if (sFives) feathers.push({ type: 'half', color: BARB_COLOR });
      else if (gFives) feathers.push({ type: 'half', color: GUST_COLOR });
    }
  } else {
    for (let i = 0; i < sFifties; i++) feathers.push({ type: 'pennant', color: BARB_COLOR });
    for (let i = 0; i < gFifties - sFifties; i++) feathers.push({ type: 'pennant', color: GUST_COLOR });
    for (let i = 0; i < gTens; i++) feathers.push({ type: 'full', color: GUST_COLOR });
    if (gFives) feathers.push({ type: 'half', color: GUST_COLOR });
  }

  return { feathers, insetSingleHalf: Math.max(sRounded, gRounded) === 5 };
}

function computeWindBarbLayout(
  m: MetarObservation,
  scale: number
): { feathers: BarbFeather[]; insetSingleHalf: boolean; staffLen: number; step: number; pennantBase: number } | null {
  if (!num(m.wspd) || m.wspd <= 0 || !num(m.wdir)) return null;
  const dotR = 5.5 * scale;
  const { feathers, insetSingleHalf } = buildBarbFeathers(m.wspd, m.wgst);
  const step = 4.2 * scale;
  const pennantBase = 5.5 * scale;

  let slotHeight = insetSingleHalf ? step : 0;
  for (const f of feathers) {
    slotHeight += f.type === 'pennant' ? pennantBase + step * 0.45 : step;
  }
  const staffLen = Math.max(28 * scale, dotR + slotHeight + 6 * scale);
  return { feathers, insetSingleHalf, staffLen, step, pennantBase };
}

export function drawWindBarb(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  m: MetarObservation | undefined,
  scale: number
): void {
  if (!m || !num(m.wspd)) return;

  const dotR = 5.5 * scale;

  if (m.wspd === 0) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, dotR + 3.5 * scale, 0, Math.PI * 2);
    ctx.strokeStyle = BARB_OUTLINE;
    ctx.lineWidth = 3.6 * scale;
    ctx.stroke();
    ctx.strokeStyle = BARB_COLOR;
    ctx.lineWidth = 1.6 * scale;
    ctx.stroke();
    ctx.restore();
    return;
  }

  const layout = computeWindBarbLayout(m, scale);
  if (!layout || !num(m.wdir)) return;

  const { feathers, insetSingleHalf, staffLen, step, pennantBase } = layout;
  const barbLen = 10 * scale;
  const halfLen = 5.5 * scale;
  const slant = 3.5 * scale;

  const traceFeather = (pos: number, f: BarbFeather, halfOnly = false) => {
    if (f.type === 'pennant') {
      ctx.beginPath();
      ctx.moveTo(0, pos);
      ctx.lineTo(barbLen, pos - slant * 0.4);
      ctx.lineTo(0, pos + pennantBase);
      ctx.closePath();
      return;
    }
    const len = f.type === 'half' || halfOnly ? halfLen : barbLen;
    const dy = slant * (len / barbLen);
    ctx.beginPath();
    ctx.moveTo(0, pos);
    ctx.lineTo(len, pos - dy);
  };

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((m.wdir * Math.PI) / 180);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Pass 1: dark outline
  ctx.strokeStyle = BARB_OUTLINE;
  ctx.fillStyle = BARB_OUTLINE;
  ctx.lineWidth = 4.2 * scale;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -staffLen);
  ctx.stroke();

  let pos = -staffLen + (insetSingleHalf ? step : 0);
  for (const f of feathers) {
    traceFeather(pos, f);
    if (f.type === 'pennant') {
      ctx.fill();
      ctx.stroke();
      pos += pennantBase + step * 0.45;
    } else {
      ctx.stroke();
      pos += step;
    }
  }

  // Pass 2: foreground staff & feathers
  ctx.lineWidth = 1.9 * scale;
  ctx.strokeStyle = BARB_COLOR;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -staffLen);
  ctx.stroke();

  pos = -staffLen + (insetSingleHalf ? step : 0);
  for (const f of feathers) {
    if (f.type === 'pennant') {
      traceFeather(pos, f);
      ctx.fillStyle = f.color;
      ctx.strokeStyle = f.color;
      ctx.lineWidth = 1.2 * scale;
      ctx.fill();
      ctx.stroke();
      ctx.lineWidth = 1.9 * scale;
      pos += pennantBase + step * 0.45;
    } else if (f.type === 'split') {
      traceFeather(pos, f, false);
      ctx.strokeStyle = GUST_COLOR;
      ctx.stroke();
      traceFeather(pos, f, true);
      ctx.strokeStyle = BARB_COLOR;
      ctx.stroke();
      pos += step;
    } else {
      traceFeather(pos, f);
      ctx.strokeStyle = f.color;
      ctx.stroke();
      pos += step;
    }
  }

  ctx.restore();
}

export interface ProjectedStation {
  id: string;
  lat: number;
  x: number;
  y: number;
  m: MetarObservation | undefined;
  cat: FlightCategory;
  color: string;
  isPublicNoMetar?: boolean;
  hasMetar?: boolean;
  name?: string;
}

export function stationLabelPos(
  s: ProjectedStation,
  scale: number
): { x: number; y: number; align: CanvasTextAlign; baseline: CanvasTextBaseline } {
  const isNoMetar = s.isPublicNoMetar || s.id in NO_METAR_AIRPORT_NAMES;
  const hasBarb = !isNoMetar && s.m && num(s.m.wspd) && s.m.wspd > 0 && num(s.m.wdir);
  if (hasBarb && num(s.m?.wdir)) {
    const dir = ((s.m.wdir % 360) + 360) % 360;
    const onRight = dir >= 180;
    return {
      x: s.x + (onRight ? 6 : -6) * scale,
      y: s.y - 4 * scale,
      align: onRight ? 'left' : 'right',
      baseline: 'alphabetic',
    };
  }
  const hasCalmRing = !isNoMetar && s.m && s.m.wspd === 0;
  return {
    x: s.x + (hasCalmRing ? 8 : 6) * scale,
    y: s.y - (hasCalmRing ? 6 : 4) * scale,
    align: 'left',
    baseline: 'alphabetic',
  };
}

const CAT_COLORS: Partial<Record<FlightCategory, string>> = {
  VFR: '#00c853',
  MVFR: '#2979ff',
  IFR: '#ff4545',
  LIFR: '#e040fb',
};

export const DEFAULT_RADAR_ZOOM = 8;
export const RADAR_RANGE_RINGS_NM = [25, 50, 100] as const;
export const DEFAULT_RING_RADIUS_NM = 100;
export const DEFAULT_TRAFFIC_RING_RADIUS_NM = 25;
export const DEFAULT_RING_FILL_RATIO = 0.92;

export type MapLayerMode = 'radar' | 'traffic';

export function getDefaultRingRadiusNm(layer: MapLayerMode): number {
  return layer === 'traffic' ? DEFAULT_TRAFFIC_RING_RADIUS_NM : DEFAULT_RING_RADIUS_NM;
}
export const MIN_RADAR_ZOOM = 5;
export const MAX_RADAR_ZOOM = 12;
export const MIN_TILE_ZOOM = 5;
export const MAX_TILE_ZOOM = 12;
export const MIN_RADAR_LAT = 20;
export const MAX_RADAR_LAT = 50;
export const MIN_RADAR_LON = -125;
export const MAX_RADAR_LON = -65;

const MAX_MERCATOR_LAT = 85.05112878;

export function clampRadarZoom(z: number): number {
  return Math.max(MIN_RADAR_ZOOM, Math.min(MAX_RADAR_ZOOM, z));
}

export function clampRadarCenter(lat: number, lon: number): { lat: number; lon: number } {
  return {
    lat: Math.max(MIN_RADAR_LAT, Math.min(MAX_RADAR_LAT, lat)),
    lon: Math.max(MIN_RADAR_LON, Math.min(MAX_RADAR_LON, lon)),
  };
}

export function lonToWorldX(lon: number, world: number): number {
  return ((lon + 180) / 360) * world;
}

export function latToWorldY(lat: number, world: number): number {
  const clamped = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  return ((1 - Math.asinh(Math.tan((clamped * Math.PI) / 180)) / Math.PI) / 2) * world;
}

export function worldXToLon(wx: number, world: number): number {
  return (wx / world) * 360 - 180;
}

export function worldYToLat(wy: number, world: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * wy) / world))) * 180) / Math.PI;
}

export function panCenterByDelta(
  centerLat: number,
  centerLon: number,
  zoom: number,
  dxPx: number,
  dyPx: number
): { lat: number; lon: number } {
  const world = 256 * 2 ** zoom;
  const nextWx = lonToWorldX(centerLon, world) - dxPx;
  const nextWy = latToWorldY(centerLat, world) - dyPx;
  return clampRadarCenter(worldYToLat(nextWy, world), worldXToLon(nextWx, world));
}

export function zoomAroundPoint(
  centerLat: number,
  centerLon: number,
  zoom: number,
  targetZoom: number,
  cursorX: number,
  cursorY: number,
  viewportW: number,
  viewportH: number
): { lat: number; lon: number; zoom: number } {
  const nextZoom = clampRadarZoom(targetZoom);
  if (nextZoom === zoom || viewportW <= 0 || viewportH <= 0) {
    return { lat: centerLat, lon: centerLon, zoom: nextZoom };
  }

  const worldBefore = 256 * 2 ** zoom;
  const worldAfter = 256 * 2 ** nextZoom;
  const ratio = worldAfter / worldBefore;
  const cursorWxBefore = lonToWorldX(centerLon, worldBefore) - viewportW / 2 + cursorX;
  const cursorWyBefore = latToWorldY(centerLat, worldBefore) - viewportH / 2 + cursorY;
  const centerWxAfter = cursorWxBefore * ratio + viewportW / 2 - cursorX;
  const centerWyAfter = cursorWyBefore * ratio + viewportH / 2 - cursorY;
  const clamped = clampRadarCenter(
    worldYToLat(centerWyAfter, worldAfter),
    worldXToLon(centerWxAfter, worldAfter)
  );
  return { ...clamped, zoom: nextZoom };
}

export function chooseTileZoom(zoom: number): number {
  return Math.max(MIN_TILE_ZOOM, Math.min(MAX_TILE_ZOOM, Math.round(zoom)));
}

export interface VisibleTileRange {
  tileZ: number;
  tileSizePx: number;
  leftPx: number;
  topPx: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export function getVisibleTileRange(
  centerLat: number,
  centerLon: number,
  zoom: number,
  viewportW: number,
  viewportH: number,
  tileZ = chooseTileZoom(zoom),
  marginTiles = 0
): VisibleTileRange {
  const world = 256 * 2 ** zoom;
  const leftPx = lonToWorldX(centerLon, world) - viewportW / 2;
  const topPx = latToWorldY(centerLat, world) - viewportH / 2;
  const tileSizePx = 256 * 2 ** (zoom - tileZ);
  const numTiles = 2 ** tileZ;

  const minX = Math.floor(leftPx / tileSizePx) - marginTiles;
  const maxX = Math.floor((leftPx + Math.max(1, viewportW) - 1) / tileSizePx) + marginTiles;
  const minY = Math.max(0, Math.floor(topPx / tileSizePx) - marginTiles);
  const maxY = Math.min(
    numTiles - 1,
    Math.floor((topPx + Math.max(1, viewportH) - 1) / tileSizePx) + marginTiles
  );

  return { tileZ, tileSizePx, leftPx, topPx, minX, maxX, minY, maxY };
}

export function computeDefaultRadarZoom(
  viewportW: number,
  viewportH: number,
  centerLat = FIELD_LAT,
  ringRadiusNm = DEFAULT_RING_RADIUS_NM
): number {
  const minDim = Math.min(viewportW, viewportH);
  if (minDim <= 0) {
    const fallbackDelta = ringRadiusNm > 0 ? Math.log2(DEFAULT_RING_RADIUS_NM / ringRadiusNm) : 0;
    return clampRadarZoom(DEFAULT_RADAR_ZOOM + fallbackDelta);
  }
  const targetDiameterPx = minDim * DEFAULT_RING_FILL_RATIO;
  const ringNmDiameter = ringRadiusNm * 2;
  const worldForRing =
    (targetDiameterPx * 21600 * Math.cos((centerLat * Math.PI) / 180)) / ringNmDiameter;
  return clampRadarZoom(Math.log2(worldForRing / 256));
}

export function computeRadarVectorScale(viewportW: number, viewportH: number): number {
  if (viewportW <= 0 || viewportH <= 0) return 1;
  return Math.max(0.85, Math.min(2, Math.min(viewportW / 440, viewportH / 330)));
}

export const STATION_VECTOR_SCALE = 0.64;

export function stationLabelFontPx(stationScale: number): number {
  return Math.max(8, Math.round(11 * stationScale));
}

export function distanceNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatMetarDisplayId(icaoId: string): string {
  const upper = icaoId.trim().toUpperCase();
  // FAA 3-character alphanumeric LIDs (containing a digit) are K-prefixed in AWC METARs (e.g. KT20 -> T20)
  return /^K(?=[A-Z0-9]{3}$)(?=.*\d)/.test(upper) ? upper.slice(1) : upper;
}

function buildProjectedStations(
  world: number,
  left: number,
  top: number,
  data: WeatherCache,
  nowMs: number,
  viewport?: { width: number; height: number },
  options?: RadarAirportViewOptions
): ProjectedStation[] {
  const active = options?.activeAirport ?? HOME_AIRPORT;
  const activeId = active.id.trim().toUpperCase();
  const activeIcao = (active.icaoId || active.id).trim().toUpperCase();
  const hide = options?.hideStationIds;
  const localMetars = fresh(data, 'metar', 1800, nowMs) || [];
  const conusMetars = fresh(data, 'metarConus', 1800, nowMs) || [];
  const hasConus = conusMetars.length > 0;
  const nowSec = nowMs / 1000;

  const latestByIcao = new Map<string, MetarObservation>();
  for (const r of [...conusMetars, ...localMetars]) {
    if (!r.icaoId || !num(r.obsTime) || nowSec - r.obsTime >= 5400) continue;
    const key = r.icaoId.trim().toUpperCase();
    const prev = latestByIcao.get(key);
    if (!prev) {
      latestByIcao.set(key, r);
    } else if (r.obsTime > prev.obsTime) {
      latestByIcao.set(key, {
        ...r,
        name: r.name ?? prev.name,
        priority: num(r.priority) ? r.priority : prev.priority,
      });
    } else if ((!prev.name && r.name) || (!num(prev.priority) && num(r.priority))) {
      latestByIcao.set(key, {
        ...prev,
        name: prev.name ?? r.name,
        priority: num(prev.priority) ? prev.priority : r.priority,
      });
    }
  }

  const stations: ProjectedStation[] = [];
  const seenMetarIds = new Set<string>();
  const seenDisplayIds = new Set<string>();
  const vpMargin = 60;

  for (const { id, lat: sLat, lon: sLon, metarId } of RADAR_AIRPORTS) {
    if (id !== activeId && hide?.has(id)) {
      seenMetarIds.add(metarId);
      seenDisplayIds.add(id);
      continue;
    }
    seenMetarIds.add(metarId);
    seenDisplayIds.add(id);
    const x = lonToWorldX(sLon, world) - left;
    const y = latToWorldY(sLat, world) - top;
    const m = latestByIcao.get(metarId);
    const cat = flightCat(m);
    const color = id in NO_METAR_AIRPORT_NAMES ? '#ffdc83' : CAT_COLORS[cat] || '#aab5bf';
    stations.push({ id, lat: sLat, x, y, m, cat, color });
  }

  if (!seenDisplayIds.has(activeId)) {
    const activeFaaK =
      active.faaId && active.faaId.trim().length === 3 ? `K${active.faaId.trim().toUpperCase()}` : '';
    const m = latestByIcao.get(activeIcao) ?? (activeFaaK ? latestByIcao.get(activeFaaK) : undefined);
    if (m) {
      seenMetarIds.add(m.icaoId.trim().toUpperCase());
    }
    seenMetarIds.add(activeIcao);
    seenDisplayIds.add(activeId);
    const x = lonToWorldX(active.lon, world) - left;
    const y = latToWorldY(active.lat, world) - top;
    const cat = flightCat(m);
    const color = !m ? (active.hasMetar ? '#aab5bf' : '#ffdc83') : CAT_COLORS[cat] || '#aab5bf';
    stations.push({
      id: activeId,
      lat: active.lat,
      x,
      y,
      m,
      cat,
      color,
      hasMetar: active.hasMetar,
      name: active.name,
    });
  }

  for (const [icaoId, m] of latestByIcao) {
    if (seenMetarIds.has(icaoId)) continue;
    if (!/^[A-Z0-9]{4}$/.test(icaoId)) continue;
    if (!num(m.lat) || !num(m.lon)) continue;
    if (!hasConus && distanceNm(active.lat, active.lon, m.lat, m.lon) > RADAR_METAR_RADIUS_NM) {
      continue;
    }

    const x = lonToWorldX(m.lon, world) - left;
    const y = latToWorldY(m.lat, world) - top;
    if (
      viewport &&
      hasConus &&
      (x < -vpMargin || x > viewport.width + vpMargin || y < -vpMargin || y > viewport.height + vpMargin)
    ) {
      continue;
    }

    const id = formatMetarDisplayId(icaoId);
    if (seenDisplayIds.has(id) || hide?.has(id) || hide?.has(icaoId)) continue;
    seenDisplayIds.add(id);

    const cat = flightCat(m);
    const color = CAT_COLORS[cat] || '#aab5bf';
    stations.push({ id, lat: m.lat, x, y, m, cat, color });
  }

  // Show public-use (not private!) non-METAR fields as yellow dots when zoomed in to ~50 NM range
  if (
    viewport &&
    options?.airports?.length &&
    viewportHalfSpanNm(world, active.lat, viewport.width, viewport.height) <= PUBLIC_NO_METAR_MAX_RADIUS_NM
  ) {
    const pubMargin = 40;
    for (const a of options.airports) {
      if (!a.publicUse) continue;
      if (!num(a.lat) || !num(a.lon)) continue;

      const x = lonToWorldX(a.lon, world) - left;
      const y = latToWorldY(a.lat, world) - top;
      if (x < -pubMargin || x > viewport.width + pubMargin || y < -pubMargin || y > viewport.height + pubMargin) {
        continue;
      }

      const id = a.id.trim().toUpperCase();
      const icao = a.icaoId?.trim().toUpperCase() || '';
      const faa = a.faaId?.trim().toUpperCase() || '';
      if (
        !id ||
        seenDisplayIds.has(id) ||
        (icao && (seenMetarIds.has(icao) || seenDisplayIds.has(icao))) ||
        (faa && (seenDisplayIds.has(faa) || (faa.length === 3 && seenMetarIds.has(`K${faa}`)))) ||
        hide?.has(id) ||
        (icao && hide?.has(icao))
      ) {
        continue;
      }
      seenDisplayIds.add(id);
      if (icao) seenMetarIds.add(icao);
      stations.push({
        id,
        lat: a.lat,
        x,
        y,
        m: undefined,
        cat: 'Unknown',
        color: a.hasMetar ? '#aab5bf' : '#ffdc83',
        isPublicNoMetar: true,
        hasMetar: a.hasMetar,
        name: a.name,
      });
    }
  }

  return stations;
}

const CRITICAL_LOCAL_STATION_SET = new Set<string>(PRIMARY_METAR_PRIORITY);

export function maxAllowedStationPriority(zoom: number): number {
  if (zoom <= 5.0) return 2;
  if (zoom <= 6.0) return 3;
  return 9;
}

export function minStationDotSpacingPx(zoom: number, vectorScale: number): number {
  const base =
    zoom <= 4.5
      ? 95
      : zoom <= 5.5
        ? 74
        : zoom <= 6.5
          ? 52
          : zoom <= 7.5
            ? 32
            : zoom <= 8.5
              ? 22
              : 14;
  return base * Math.max(0.85, Math.min(1.4, vectorScale * 0.8));
}

/**
 * Deterministically filters out overlapping station dots using a spatial grid hash.
 * Pinned local airports always win, followed by AWC `priority` (0 = major hub -> 9 = small strip),
 * then station ID — preventing airports from flickering while panning.
 */
export function declutterStations(
  stations: readonly ProjectedStation[],
  viewportW: number,
  viewportH: number,
  zoom: number,
  vectorScale = 1,
  activeAirportId = HOME_AIRPORT.id
): ProjectedStation[] {
  const spacing = minStationDotSpacingPx(zoom, vectorScale);
  const maxPriority = maxAllowedStationPriority(zoom);
  if (stations.length <= 2 || spacing <= 0) return [...stations];

  const sorted = [...stations].sort((a, b) => {
    if (a.id === activeAirportId && b.id !== activeAirportId) return -1;
    if (b.id === activeAirportId && a.id !== activeAirportId) return 1;

    const rankA = STATION_PRIORITY_RANK.get(a.id) ?? 999;
    const rankB = STATION_PRIORITY_RANK.get(b.id) ?? 999;
    if (rankA !== rankB) return rankA - rankB;

    const priA = a.isPublicNoMetar ? 10 : num(a.m?.priority) ? a.m.priority : 9;
    const priB = b.isPublicNoMetar ? 10 : num(b.m?.priority) ? b.m.priority : 9;
    if (priA !== priB) return priA - priB;

    return a.id.localeCompare(b.id);
  });

  const minDistSq = spacing * spacing;
  const grid = new Map<string, Array<{ x: number; y: number }>>();
  const margin = 40;
  const kept: ProjectedStation[] = [];

  const insert = (x: number, y: number) => {
    const cx = Math.floor(x / spacing);
    const cy = Math.floor(y / spacing);
    const key = `${cx}:${cy}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push({ x, y });
  };

  const hasNeighbor = (x: number, y: number): boolean => {
    const cx = Math.floor(x / spacing);
    const cy = Math.floor(y / spacing);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(`${cx + dx}:${cy + dy}`);
        if (!bucket) continue;
        for (const p of bucket) {
          const ddx = p.x - x;
          const ddy = p.y - y;
          if (ddx * ddx + ddy * ddy < minDistSq) return true;
        }
      }
    }
    return false;
  };

  for (const s of sorted) {
    const isActive = s.id === activeAirportId;
    const isAlwaysKeep =
      isActive || (zoom >= 6.5 && CRITICAL_LOCAL_STATION_SET.has(s.id));
    if (
      !isAlwaysKeep &&
      (s.x < -margin || s.x > viewportW + margin || s.y < -margin || s.y > viewportH + margin)
    ) {
      continue;
    }

    if (isAlwaysKeep) {
      if (
        !isActive &&
        (s.x < -margin || s.x > viewportW + margin || s.y < -margin || s.y > viewportH + margin)
      ) {
        continue;
      }
      kept.push(s);
      if (s.x >= -margin && s.x <= viewportW + margin && s.y >= -margin && s.y <= viewportH + margin) {
        insert(s.x, s.y);
      }
      continue;
    }

    const stationPri = num(s.m?.priority) ? s.m.priority : 9;
    const isPinnedLocal = STATION_PRIORITY_RANK.has(s.id) && zoom >= 6.0;
    if (!s.isPublicNoMetar && !isPinnedLocal && stationPri > maxPriority) continue;

    if (hasNeighbor(s.x, s.y)) continue;
    kept.push(s);
    insert(s.x, s.y);
  }

  return kept;
}

export function projectViewport(
  zoom: number,
  lat: number,
  lon: number,
  viewportW: number,
  viewportH: number,
  data: WeatherCache,
  nowMs = Date.now(),
  options?: RadarAirportViewOptions
): {
  W: number;
  H: number;
  world: number;
  left: number;
  top: number;
  stations: ProjectedStation[];
} {
  const world = 256 * 2 ** zoom;
  const left = lonToWorldX(lon, world) - viewportW / 2;
  const top = latToWorldY(lat, world) - viewportH / 2;
  const stations = buildProjectedStations(
    world,
    left,
    top,
    data,
    nowMs,
    {
      width: viewportW,
      height: viewportH,
    },
    options
  );
  return { W: viewportW, H: viewportH, world, left, top, stations };
}

export function projectMap(
  zoomLevel: number,
  lat: number,
  lon: number,
  scale: number,
  data: WeatherCache,
  nowMs = Date.now(),
  viewportW = 384,
  viewportH = 284
): {
  z: number;
  W: number;
  H: number;
  world: number;
  left: number;
  top: number;
  stations: ProjectedStation[];
} {
  const z = zoomLevel + (scale === 2 ? 1 : 0);
  const W = viewportW * scale;
  const H = viewportH * scale;
  const world = 256 * 2 ** z;
  const left = lonToWorldX(lon, world) - W / 2;
  const top = latToWorldY(lat, world) - H / 2;
  const stations = buildProjectedStations(world, left, top, data, nowMs);

  return { z, W, H, world, left, top, stations };
}

export interface HoveredStationHit {
  s: ProjectedStation;
  boxX: number;
  boxY: number;
  rect: DOMRect;
}

export interface ProjectedAircraft {
  ac: TrafficAircraft;
  x: number;
  y: number;
  lat: number;
  lon: number;
  color: string;
  isLowAlt: boolean;
  distSqFromField: number;
}

export interface ProjectedSigmet {
  sigmet: ActiveSigmet;
  rings: Array<Array<{ x: number; y: number }>>;
  labelX: number;
  labelY: number;
  bounds: ScreenBox;
}

export interface ProjectedTfr {
  tfr: ActiveTfr;
  rings: Array<Array<{ x: number; y: number }>>;
  labelX: number;
  labelY: number;
  bounds: ScreenBox;
}

export type HoveredRadarHit =
  | {
      kind: 'station';
      s: ProjectedStation;
      boxX: number;
      boxY: number;
      rect: DOMRect;
    }
  | {
      kind: 'aircraft';
      ac: TrafficAircraft;
      boxX: number;
      boxY: number;
      rect: DOMRect;
    }
  | {
      kind: 'sigmet';
      sigmet: ActiveSigmet;
      boxX: number;
      boxY: number;
      rect: DOMRect;
    }
  | {
      kind: 'tfr';
      tfr: ActiveTfr;
      boxX: number;
      boxY: number;
      rect: DOMRect;
    };

const LOW_ALT_TRAFFIC_COLOR = '#5ee3ff';
const HIGH_ALT_TRAFFIC_COLOR = '#9dc4e4';
const GROUND_TRAFFIC_COLOR = '#8ea6ba';

export function projectAircraft(
  zoom: number,
  centerLat: number,
  centerLon: number,
  viewportW: number,
  viewportH: number,
  snapshot: TrafficSnapshot | null | undefined,
  filterMode: TrafficFilterMode = 'low',
  nowMs = Date.now()
): ProjectedAircraft[] {
  if (
    !snapshot ||
    !snapshot.aircraft.length ||
    snapshot.fetchedMs <= 0 ||
    nowMs - snapshot.fetchedMs > ADSB_STALE_MS ||
    viewportW <= 0 ||
    viewportH <= 0
  ) {
    return [];
  }

  const filtered = filterTrafficAircraft(snapshot.aircraft, filterMode, zoom);
  if (!filtered.length) return [];

  const world = 256 * 2 ** zoom;
  const left = lonToWorldX(centerLon, world) - viewportW / 2;
  const top = latToWorldY(centerLat, world) - viewportH / 2;
  const margin = 60;
  const cosFieldLat = Math.cos((FIELD_LAT * Math.PI) / 180);

  const result: ProjectedAircraft[] = [];
  for (const ac of filtered) {
    const pos = extrapolateAircraftPosition(ac, snapshot.fetchedMs, nowMs);
    const x = lonToWorldX(pos.lon, world) - left;
    const y = latToWorldY(pos.lat, world) - top;
    if (x < -margin || x > viewportW + margin || y < -margin || y > viewportH + margin) {
      continue;
    }
    const isLowAlt = isLowAltitudeAircraft(ac);
    const color = ac.onGround
      ? GROUND_TRAFFIC_COLOR
      : isLowAlt
        ? LOW_ALT_TRAFFIC_COLOR
        : HIGH_ALT_TRAFFIC_COLOR;
    const dLat = pos.lat - FIELD_LAT;
    const dLon = (pos.lon - FIELD_LON) * cosFieldLat;
    result.push({
      ac,
      x,
      y,
      lat: pos.lat,
      lon: pos.lon,
      color,
      isLowAlt,
      distSqFromField: dLat * dLat + dLon * dLon,
    });
  }

  // Sort high-altitude / ground first so low-altitude traffic draws on top
  result.sort((a, b) => {
    const rankA = a.ac.onGround ? 0 : a.isLowAlt ? 2 : 1;
    const rankB = b.ac.onGround ? 0 : b.isLowAlt ? 2 : 1;
    if (rankA !== rankB) return rankA - rankB;
    return b.distSqFromField - a.distSqFromField;
  });

  return result;
}

export interface PlacedTrafficLabel {
  p: ProjectedAircraft;
  line1: string;
  line2: string;
  x: number;
  y: number;
  lineH: number;
  box: ScreenBox;
}

export function trafficLabelFontPx(scale: number): number {
  return Math.max(9, Math.round(9.5 * scale));
}

export function aircraftIconRadius(p: Pick<ProjectedAircraft, 'ac' | 'isLowAlt'>, scale: number): number {
  return (p.ac.onGround ? 5 : p.isLowAlt ? 7.5 : 6.5) * scale;
}

export function layoutTrafficLabels(
  projected: readonly ProjectedAircraft[],
  baseOccupied: readonly ScreenBox[],
  viewportW: number,
  viewportH: number,
  zoom: number,
  scale: number,
  measureWidth?: (text: string) => number
): PlacedTrafficLabel[] {
  if (!projected.length || viewportW <= 0 || viewportH <= 0) return [];

  const occupied: ScreenBox[] = [...baseOccupied];
  for (const p of projected) {
    if (p.ac.onGround && zoom < 12) continue;
    const r = aircraftIconRadius(p, scale);
    occupied.push({
      x1: p.x - r,
      y1: p.y - r,
      x2: p.x + r,
      y2: p.y + r,
    });
  }

  const fontPx = trafficLabelFontPx(scale);
  const lineH = fontPx * 1.12;
  const measure = measureWidth ?? ((text: string) => text.length * fontPx * 0.64);
  const placed: PlacedTrafficLabel[] = [];

  for (let i = projected.length - 1; i >= 0; i--) {
    const p = projected[i];
    if (p.ac.onGround && zoom < 12) continue;

    const line1 = formatAircraftMapLabel(p.ac);
    const line2 = formatAircraftAltitudeTag(p.ac);
    const textW = Math.max(measure(line1), line2 ? measure(line2) : 0);
    const boxH = line2 ? lineH * 2 : lineH;
    const r = aircraftIconRadius(p, scale);
    const padX = r + 2.5 * scale;
    const midTopY = p.y - boxH / 2;

    const slots = [
      { x: p.x + padX, y: midTopY },
      { x: p.x - padX - textW, y: midTopY },
      { x: p.x - textW / 2, y: p.y + r + 2 * scale },
      { x: p.x - textW / 2, y: p.y - r - boxH - 2 * scale },
    ];
    const candidateBoxes: ScreenBox[] = slots.map((s) => ({
      x1: s.x - 1,
      y1: s.y - 0.5,
      x2: s.x + textW + 1,
      y2: s.y + boxH + 0.5,
    }));

    const pickedIdx = placeLabelBox(candidateBoxes, occupied, viewportW, viewportH, 4);
    if (pickedIdx < 0) continue;

    const slot = slots[pickedIdx];
    placed.push({
      p,
      line1,
      line2,
      x: slot.x,
      y: slot.y,
      lineH,
      box: candidateBoxes[pickedIdx],
    });
  }

  return placed;
}

export interface ScreenBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export function boxesOverlap(a: ScreenBox, b: ScreenBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

export function placeLabelBox(
  candidates: readonly ScreenBox[],
  occupied: ScreenBox[],
  viewportW: number,
  viewportH: number,
  margin = 4
): number {
  for (let i = 0; i < candidates.length; i++) {
    const box = candidates[i];
    if (box.x1 < margin || box.x2 > viewportW - margin || box.y1 < margin || box.y2 > viewportH - margin) {
      continue;
    }
    if (!occupied.some((o) => boxesOverlap(box, o))) {
      occupied.push(box);
      return i;
    }
  }
  return -1;
}

export interface PlacedStationLabel {
  s: ProjectedStation;
  x: number;
  y: number;
  box: ScreenBox;
}

export interface StationLabelLayout {
  labels: PlacedStationLabel[];
  byId: Map<string, PlacedStationLabel>;
  occupied: ScreenBox[];
}

const STATION_PRIORITY_ORDER = [
  '50R',
  'KHYI',
  'KAUS',
  'KSAT',
  'KBAZ',
  'KEDC',
  'KGTU',
  'KSSF',
  'T20',
  '3T5',
  'KGYB',
] as const;

const STATION_PRIORITY_RANK = new Map<string, number>(
  STATION_PRIORITY_ORDER.map((id, idx) => [id, idx])
);

function appendStationObstacleBoxes(
  s: ProjectedStation,
  scale: number,
  occupied: ScreenBox[]
): void {
  const isNoMetar = s.id in NO_METAR_AIRPORT_NAMES;
  const hasCalmRing = !isNoMetar && s.m && s.m.wspd === 0;
  const dotPad = (hasCalmRing ? 10 : 7) * scale;
  occupied.push({
    x1: s.x - dotPad,
    y1: s.y - dotPad,
    x2: s.x + dotPad,
    y2: s.y + dotPad,
  });

  if (isNoMetar || !s.m || !num(s.m.wdir)) return;
  const barb = computeWindBarbLayout(s.m, scale);
  if (!barb) return;

  const angle = (s.m.wdir * Math.PI) / 180;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const segHalf = 5 * scale;
  const steps = 4;
  for (let i = 1; i <= steps; i++) {
    const r = 10 * scale + ((barb.staffLen - 10 * scale) * i) / steps;
    const lx = i >= steps - 1 ? 4.5 * scale : 0;
    const ly = -r;
    const wx = s.x + lx * cosA - ly * sinA;
    const wy = s.y + lx * sinA + ly * cosA;
    occupied.push({
      x1: wx - segHalf,
      y1: wy - segHalf,
      x2: wx + segHalf,
      y2: wy + segHalf,
    });
  }
}

export function layoutStationLabels(
  stations: readonly ProjectedStation[],
  viewportW: number,
  viewportH: number,
  scale: number,
  measureWidth?: (text: string) => number,
  activeAirportId = HOME_AIRPORT.id
): StationLabelLayout {
  const occupied: ScreenBox[] = [];
  const labels: PlacedStationLabel[] = [];
  const byId = new Map<string, PlacedStationLabel>();

  if (viewportW <= 0 || viewportH <= 0) {
    return { labels, byId, occupied };
  }

  const fontPx = stationLabelFontPx(scale);
  const textH = fontPx * 1.05;
  const measure = measureWidth ?? ((text: string) => text.length * fontPx * 0.68);
  const margin = 24;

  const visibleStations = stations.filter(
    (s) =>
      s.x >= -margin &&
      s.x <= viewportW + margin &&
      s.y >= -margin &&
      s.y <= viewportH + margin
  );

  for (const s of visibleStations) {
    appendStationObstacleBoxes(s, scale, occupied);
  }

  const home = visibleStations.find((s) => s.id === activeAirportId);
  const refX = home?.x ?? viewportW / 2;
  const refY = home?.y ?? viewportH / 2;

  const prioritized = [...visibleStations].sort((a, b) => {
    const rankA = STATION_PRIORITY_RANK.get(a.id) ?? 999;
    const rankB = STATION_PRIORITY_RANK.get(b.id) ?? 999;
    if (rankA !== rankB) return rankA - rankB;
    const priA = a.isPublicNoMetar ? 10 : num(a.m?.priority) ? a.m.priority : 9;
    const priB = b.isPublicNoMetar ? 10 : num(b.m?.priority) ? b.m.priority : 9;
    if (priA !== priB) return priA - priB;
    const distA = (a.x - refX) ** 2 + (a.y - refY) ** 2;
    const distB = (b.x - refX) ** 2 + (b.y - refY) ** 2;
    if (distA !== distB) return distA - distB;
    return a.id.localeCompare(b.id);
  });

  for (const s of prioritized) {
    const isNoMetar = s.id in NO_METAR_AIRPORT_NAMES;
    const hasCalmRing = !isNoMetar && s.m && s.m.wspd === 0;
    const hasBarb = !isNoMetar && s.m && num(s.m.wspd) && s.m.wspd > 0 && num(s.m.wdir);
    const preferRight =
      hasBarb && num(s.m?.wdir) ? ((s.m.wdir % 360) + 360) % 360 >= 180 : true;

    const textW = measure(s.id);
    const dotPad = (hasCalmRing ? 10 : 7) * scale;
    const offsetX = dotPad + 1.5 * scale;
    const rightX = s.x + offsetX;
    const leftX = s.x - offsetX - textW;
    const centerX = s.x - textW / 2;

    const aboveY = s.y - textH - 2 * scale;
    const belowY = s.y + 3 * scale;
    const midY = s.y - textH / 2;
    const clearBelowY = s.y + dotPad + 2 * scale;
    const clearAboveY = s.y - dotPad - textH - 2 * scale;

    const rightSlots = [
      { x: rightX, y: aboveY },
      { x: rightX, y: belowY },
      { x: rightX, y: midY },
    ];
    const leftSlots = [
      { x: leftX, y: aboveY },
      { x: leftX, y: belowY },
      { x: leftX, y: midY },
    ];
    const centerSlots = [
      { x: centerX, y: clearBelowY },
      { x: centerX, y: clearAboveY },
    ];

    const slots = preferRight
      ? [...rightSlots, ...leftSlots, ...centerSlots]
      : [...leftSlots, ...rightSlots, ...centerSlots];

    const candidateBoxes: ScreenBox[] = slots.map((slot) => ({
      x1: slot.x - 1,
      y1: slot.y - 0.5,
      x2: slot.x + textW + 1,
      y2: slot.y + textH + 0.5,
    }));

    let pickedIdx = placeLabelBox(candidateBoxes, occupied, viewportW, viewportH, 4);
    if (pickedIdx < 0) {
      const homeInBounds =
        s.id === activeAirportId &&
        s.x >= 4 &&
        s.x <= viewportW - 4 &&
        s.y >= 4 &&
        s.y <= viewportH - 4;
      if (!homeInBounds) continue;
      pickedIdx = 0;
    }

    const slot = slots[pickedIdx];
    const placed: PlacedStationLabel = {
      s,
      x: slot.x,
      y: slot.y,
      box: candidateBoxes[pickedIdx],
    };
    labels.push(placed);
    byId.set(s.id, placed);
  }

  return { labels, byId, occupied };
}

export function findHoveredStation(
  rb: HTMLElement,
  clientX: number,
  clientY: number,
  zoom: number,
  centerLat: number,
  centerLon: number,
  data: WeatherCache,
  nowMs = Date.now(),
  options?: RadarAirportViewOptions
): HoveredStationHit | null {
  const rect = rb.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const cursorX = clientX - rect.left;
  const cursorY = clientY - rect.top;
  const vectorScale = computeRadarVectorScale(rect.width, rect.height);
  const stationScale = vectorScale * STATION_VECTOR_SCALE;
  const activeId = options?.activeAirport?.id ?? HOME_AIRPORT.id;
  const { stations: rawStations } = projectViewport(
    zoom,
    centerLat,
    centerLon,
    rect.width,
    rect.height,
    data,
    nowMs,
    options
  );
  const stations = declutterStations(rawStations, rect.width, rect.height, zoom, vectorScale, activeId);
  const layout = layoutStationLabels(stations, rect.width, rect.height, stationScale, undefined, activeId);

  const dotHitRadius = Math.max(16, 12 * vectorScale);
  const labelPad = 4 * vectorScale;

  let best: HoveredStationHit | null = null;
  let bestScore = Infinity;
  for (const s of stations) {
    const boxX = s.x;
    const boxY = s.y;
    const dotDist = Math.hypot(cursorX - boxX, cursorY - boxY);
    const label = layout.byId.get(s.id);
    const inLabel =
      label !== undefined &&
      cursorX >= label.box.x1 - labelPad &&
      cursorX <= label.box.x2 + labelPad &&
      cursorY >= label.box.y1 - labelPad &&
      cursorY <= label.box.y2 + labelPad;
    const score =
      dotDist <= dotHitRadius
        ? dotDist
        : inLabel && label
          ? Math.abs(cursorY - (label.box.y1 + label.box.y2) / 2) + dotHitRadius
          : Infinity;
    if (score < bestScore) {
      bestScore = score;
      best = { s, boxX, boxY, rect };
    }
  }
  return best;
}

export function findHoveredTarget(
  rb: HTMLElement,
  clientX: number,
  clientY: number,
  zoom: number,
  centerLat: number,
  centerLon: number,
  data: WeatherCache,
  weatherNowMs: number,
  traffic?: {
    enabled: boolean;
    snapshot: TrafficSnapshot | null;
    filterMode: TrafficFilterMode;
    nowMs: number;
  },
  options?: RadarAirportViewOptions
): HoveredRadarHit | null {
  const stationHit = findHoveredStation(
    rb,
    clientX,
    clientY,
    zoom,
    centerLat,
    centerLon,
    data,
    weatherNowMs,
    options
  );

  const rect = rb.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const cursorX = clientX - rect.left;
  const cursorY = clientY - rect.top;

  if (traffic?.enabled && traffic.snapshot?.aircraft.length) {
    const vectorScale = computeRadarVectorScale(rect.width, rect.height);
    const acHitRadius = Math.max(14, 11 * vectorScale);

    const projected = projectAircraft(
      zoom,
      centerLat,
      centerLon,
      rect.width,
      rect.height,
      traffic.snapshot,
      traffic.filterMode,
      traffic.nowMs
    );

    let bestAc: ProjectedAircraft | null = null;
    let bestAcDist = Infinity;
    // Iterate from highest draw priority (low-alt, closest to 50R) downward
    for (let i = projected.length - 1; i >= 0; i--) {
      const p = projected[i];
      const dist = Math.hypot(cursorX - p.x, cursorY - p.y);
      if (dist <= acHitRadius && dist < bestAcDist) {
        bestAcDist = dist;
        bestAc = p;
      }
    }

    if (
      bestAc &&
      (!stationHit || bestAcDist <= Math.hypot(cursorX - stationHit.boxX, cursorY - stationHit.boxY))
    ) {
      return {
        kind: 'aircraft',
        ac: bestAc.ac,
        boxX: bestAc.x,
        boxY: bestAc.y,
        rect,
      };
    }
  }

  if (stationHit) {
    return { kind: 'station', ...stationHit };
  }

  const tfrs = projectTfrs(zoom, centerLat, centerLon, rect.width, rect.height, data, weatherNowMs);
  const tfrHit = findPolygonHit(tfrs, cursorX, cursorY);
  if (tfrHit) {
    return {
      kind: 'tfr',
      tfr: tfrHit.tfr,
      boxX: cursorX,
      boxY: cursorY,
      rect,
    };
  }

  const sigmets = projectSigmets(zoom, centerLat, centerLon, rect.width, rect.height, data, weatherNowMs);
  const sigmetHit = findPolygonHit(sigmets, cursorX, cursorY);
  if (sigmetHit) {
    return {
      kind: 'sigmet',
      sigmet: sigmetHit.sigmet,
      boxX: cursorX,
      boxY: cursorY,
      rect,
    };
  }

  return null;
}

function findPolygonHit<T extends { bounds: ScreenBox; rings: Array<Array<{ x: number; y: number }>> }>(
  items: readonly T[],
  cursorX: number,
  cursorY: number
): T | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (
      cursorX < item.bounds.x1 ||
      cursorX > item.bounds.x2 ||
      cursorY < item.bounds.y1 ||
      cursorY > item.bounds.y2
    ) {
      continue;
    }
    if (item.rings.some((ring) => pointInRing(cursorX, cursorY, ring))) {
      return item;
    }
  }
  return null;
}

export function pointInRing(
  px: number,
  py: number,
  ring: ReadonlyArray<{ x: number; y: number }>
): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function projectPolygonItems<T extends { rings: Array<Array<[number, number]>> }>(
  zoom: number,
  centerLat: number,
  centerLon: number,
  viewportW: number,
  viewportH: number,
  active: readonly T[]
): Array<{
  item: T;
  rings: Array<Array<{ x: number; y: number }>>;
  labelX: number;
  labelY: number;
  bounds: ScreenBox;
}> {
  if (viewportW <= 0 || viewportH <= 0 || !active.length) return [];

  const world = 256 * 2 ** zoom;
  const left = lonToWorldX(centerLon, world) - viewportW / 2;
  const top = latToWorldY(centerLat, world) - viewportH / 2;
  const margin = 20;

  const projected: Array<{
    item: T;
    rings: Array<Array<{ x: number; y: number }>>;
    labelX: number;
    labelY: number;
    bounds: ScreenBox;
  }> = [];

  for (const item of active) {
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;

    const rings = item.rings.map((ring) =>
      ring.map(([lon, lat]) => {
        const x = lonToWorldX(lon, world) - left;
        const y = latToWorldY(lat, world) - top;
        if (x < x1) x1 = x;
        if (y < y1) y1 = y;
        if (x > x2) x2 = x;
        if (y > y2) y2 = y;
        return { x, y };
      })
    );

    if (x2 < -margin || x1 > viewportW + margin || y2 < -margin || y1 > viewportH + margin) {
      continue;
    }

    const primary = rings[0];
    const last = primary[primary.length - 1];
    const count =
      primary.length > 1 && primary[0].x === last.x && primary[0].y === last.y
        ? primary.length - 1
        : primary.length;
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < count; i++) {
      sumX += primary[i].x;
      sumY += primary[i].y;
    }
    let labelX = sumX / count;
    let labelY = sumY / count;

    const pad = 28;
    if (
      labelX < pad ||
      labelX > viewportW - pad ||
      labelY < pad ||
      labelY > viewportH - pad
    ) {
      const visX1 = Math.max(pad, Math.min(viewportW - pad, x1));
      const visX2 = Math.max(pad, Math.min(viewportW - pad, x2));
      const visY1 = Math.max(pad, Math.min(viewportH - pad, y1));
      const visY2 = Math.max(pad, Math.min(viewportH - pad, y2));
      labelX = (visX1 + visX2) / 2;
      labelY = (visY1 + visY2) / 2;
    }

    projected.push({
      item,
      rings,
      labelX,
      labelY,
      bounds: { x1, y1, x2, y2 },
    });
  }

  return projected;
}

export function projectSigmets(
  zoom: number,
  centerLat: number,
  centerLon: number,
  viewportW: number,
  viewportH: number,
  data: WeatherCache,
  nowMs = Date.now()
): ProjectedSigmet[] {
  return projectPolygonItems(
    zoom,
    centerLat,
    centerLon,
    viewportW,
    viewportH,
    getActiveSigmets(data, nowMs)
  ).map(({ item, rings, labelX, labelY, bounds }) => ({
    sigmet: item,
    rings,
    labelX,
    labelY,
    bounds,
  }));
}

export function projectTfrs(
  zoom: number,
  centerLat: number,
  centerLon: number,
  viewportW: number,
  viewportH: number,
  data: WeatherCache,
  nowMs = Date.now()
): ProjectedTfr[] {
  return projectPolygonItems(
    zoom,
    centerLat,
    centerLon,
    viewportW,
    viewportH,
    getActiveTfrs(data, nowMs)
  ).map(({ item, rings, labelX, labelY, bounds }) => ({
    tfr: item,
    rings,
    labelX,
    labelY,
    bounds,
  }));
}
