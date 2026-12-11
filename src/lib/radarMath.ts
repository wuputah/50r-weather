import { RADAR_AIRPORTS } from '~/config/station';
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

export function projectMap(
  zoomLevel: number,
  lat: number,
  lon: number,
  scale: number,
  data: WeatherCache,
  nowMs = Date.now()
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
  const W = 384 * scale;
  const H = 284 * scale;
  const world = 256 * 2 ** z;
  const px = ((lon + 180) / 360) * world;
  const py = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world;
  const left = px - W / 2;
  const top = py - H / 2;
  const metars = fresh(data, 'metar', 1800, nowMs) || [];
  const nowSec = nowMs / 1000;

  const stations: ProjectedStation[] = RADAR_AIRPORTS.map(({ id, lat: sLat, lon: sLon, metarId }) => {
    const x = ((sLon + 180) / 360) * world - left;
    const y = ((1 - Math.asinh(Math.tan((sLat * Math.PI) / 180)) / Math.PI) / 2) * world - top;
    const m = metars
      .filter((r) => r.icaoId === metarId && nowSec - r.obsTime < 5400)
      .sort((a, b) => b.obsTime - a.obsTime)[0];
    const cat = flightCat(m);
    const color = id === '50R' ? '#ffdc83' : CAT_COLORS[cat] || '#aab5bf';
    return { id, lat: sLat, x, y, m, cat, color };
  });

  return { z, W, H, world, left, top, stations };
}

export interface HoveredStationHit {
  s: ProjectedStation;
  boxX: number;
  boxY: number;
  rect: DOMRect;
}

export function radarBoxGeometry(rb: HTMLElement): {
  rect: DOMRect;
  drawW: number;
  drawH: number;
  offsetX: number;
  offsetY: number;
} | null {
  const rect = rb.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const mapAspect = 384 / 284;
  const boxAspect = rect.width / rect.height;
  const drawW = boxAspect > mapAspect ? rect.height * mapAspect : rect.width;
  const drawH = boxAspect > mapAspect ? rect.height : rect.width / mapAspect;
  return {
    rect,
    drawW,
    drawH,
    offsetX: (rect.width - drawW) / 2,
    offsetY: (rect.height - drawH) / 2,
  };
}

export function findHoveredStation(
  rb: HTMLElement,
  clientX: number,
  clientY: number,
  zoom: number,
  centerLat: number,
  centerLon: number,
  data: WeatherCache
): HoveredStationHit | null {
  const geom = radarBoxGeometry(rb);
  if (!geom) return null;
  const { rect, drawW, drawH, offsetX, offsetY } = geom;
  const cursorX = clientX - rect.left;
  const cursorY = clientY - rect.top;
  const { stations } = projectMap(zoom, centerLat, centerLon, 1, data);

  let best: HoveredStationHit | null = null;
  let bestScore = Infinity;
  for (const s of stations) {
    const boxX = offsetX + (s.x / 384) * drawW;
    const boxY = offsetY + (s.y / 284) * drawH;
    const dotDist = Math.hypot(cursorX - boxX, cursorY - boxY);
    const pos = stationLabelPos(s, 1);
    const labelLeft = pos.align === 'right' ? offsetX + ((s.x - 42) / 384) * drawW : boxX;
    const labelRight = pos.align === 'right' ? boxX : offsetX + ((s.x + 42) / 384) * drawW;
    const labelY = offsetY + ((pos.y - 4) / 284) * drawH;
    const inLabel =
      cursorX >= labelLeft && cursorX <= labelRight && Math.abs(cursorY - labelY) <= 10;
    const score = dotDist <= 18 ? dotDist : inLabel ? Math.abs(cursorY - labelY) + 18 : Infinity;
    if (score < bestScore) {
      bestScore = score;
      best = { s, boxX, boxY, rect };
    }
  }
  return best;
}
