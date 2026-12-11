import { FIELD_LAT, RADAR_AIRPORTS } from '~/config/station';
import { flightCat } from '~/lib/aviation';
import { fresh, num } from '~/lib/time';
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

  if (!num(m.wdir)) return;

  const { feathers, insetSingleHalf } = buildBarbFeathers(m.wspd, m.wgst);
  const barbLen = 10 * scale;
  const halfLen = 5.5 * scale;
  const slant = 3.5 * scale;
  const step = 4.2 * scale;
  const pennantBase = 5.5 * scale;

  let slotHeight = insetSingleHalf ? step : 0;
  for (const f of feathers) {
    slotHeight += f.type === 'pennant' ? pennantBase + step * 0.45 : step;
  }
  const staffLen = Math.max(28 * scale, dotR + slotHeight + 6 * scale);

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
}

export function stationLabelPos(
  s: ProjectedStation,
  scale: number
): { x: number; y: number; align: CanvasTextAlign; baseline: CanvasTextBaseline } {
  const hasBarb = s.id !== '50R' && s.m && num(s.m.wspd) && s.m.wspd > 0 && num(s.m.wdir);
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
  const hasCalmRing = s.id !== '50R' && s.m && s.m.wspd === 0;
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

export const DEFAULT_RADAR_ZOOM = 9;
export const DEFAULT_RING_RADIUS_NM = 50;
export const DEFAULT_RING_FILL_RATIO = 0.84;
export const MIN_RADAR_ZOOM = 6;
export const MAX_RADAR_ZOOM = 12;
export const MIN_TILE_ZOOM = 6;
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
  centerLat = FIELD_LAT
): number {
  const minDim = Math.min(viewportW, viewportH);
  if (minDim <= 0) return DEFAULT_RADAR_ZOOM;
  const targetDiameterPx = minDim * DEFAULT_RING_FILL_RATIO;
  const ringNmDiameter = DEFAULT_RING_RADIUS_NM * 2;
  const worldForRing =
    (targetDiameterPx * 21600 * Math.cos((centerLat * Math.PI) / 180)) / ringNmDiameter;
  return clampRadarZoom(Math.log2(worldForRing / 256));
}

export function computeRadarVectorScale(viewportW: number, viewportH: number): number {
  if (viewportW <= 0 || viewportH <= 0) return 1;
  return Math.max(0.85, Math.min(2, Math.min(viewportW / 440, viewportH / 330)));
}

function buildProjectedStations(
  world: number,
  left: number,
  top: number,
  data: WeatherCache,
  nowMs: number
): ProjectedStation[] {
  const metars = fresh(data, 'metar', 1800, nowMs) || [];
  const nowSec = nowMs / 1000;

  return RADAR_AIRPORTS.map(({ id, lat: sLat, lon: sLon, metarId }) => {
    const x = lonToWorldX(sLon, world) - left;
    const y = latToWorldY(sLat, world) - top;
    const m = metars
      .filter((r) => r.icaoId === metarId && nowSec - r.obsTime < 5400)
      .sort((a, b) => b.obsTime - a.obsTime)[0];
    const cat = flightCat(m);
    const color = id === '50R' ? '#ffdc83' : CAT_COLORS[cat] || '#aab5bf';
    return { id, lat: sLat, x, y, m, cat, color };
  });
}

export function projectViewport(
  zoom: number,
  lat: number,
  lon: number,
  viewportW: number,
  viewportH: number,
  data: WeatherCache,
  nowMs = Date.now()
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
  const stations = buildProjectedStations(world, left, top, data, nowMs);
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

export function findHoveredStation(
  rb: HTMLElement,
  clientX: number,
  clientY: number,
  zoom: number,
  centerLat: number,
  centerLon: number,
  data: WeatherCache,
  nowMs = Date.now()
): HoveredStationHit | null {
  const rect = rb.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const cursorX = clientX - rect.left;
  const cursorY = clientY - rect.top;
  const vectorScale = computeRadarVectorScale(rect.width, rect.height);
  const { stations } = projectViewport(zoom, centerLat, centerLon, rect.width, rect.height, data, nowMs);

  const dotHitRadius = Math.max(16, 12 * vectorScale);
  const labelSpan = 42 * vectorScale;
  const labelHalfH = Math.max(10, 8 * vectorScale);

  let best: HoveredStationHit | null = null;
  let bestScore = Infinity;
  for (const s of stations) {
    const boxX = s.x;
    const boxY = s.y;
    const dotDist = Math.hypot(cursorX - boxX, cursorY - boxY);
    const pos = stationLabelPos(s, vectorScale);
    const labelLeft = pos.align === 'right' ? s.x - labelSpan : boxX;
    const labelRight = pos.align === 'right' ? boxX : s.x + labelSpan;
    const labelY = pos.y - 4 * vectorScale;
    const inLabel =
      cursorX >= labelLeft && cursorX <= labelRight && Math.abs(cursorY - labelY) <= labelHalfH;
    const score =
      dotDist <= dotHitRadius
        ? dotDist
        : inLabel
          ? Math.abs(cursorY - labelY) + dotHitRadius
          : Infinity;
    if (score < bestScore) {
      bestScore = score;
      best = { s, boxX, boxY, rect };
    }
  }
  return best;
}
