import { RADAR_AIRPORTS } from '~/config/station';
import {
  chooseTileZoom,
  computeRadarVectorScale,
  drawWindBarb,
  getVisibleTileRange,
  MAX_TILE_ZOOM,
  MIN_TILE_ZOOM,
  projectViewport,
  stationLabelPos,
  type VisibleTileRange,
} from '~/lib/radarMath';
import { RadarTileCache, wrapTileX } from '~/lib/radarTileCache';
import type { WeatherCache } from '~/types/weather';

export const RADAR_OPACITY = 0.5;

export function esriTileUrl(
  service: 'World_Dark_Gray_Base' | 'World_Dark_Gray_Reference',
  z: number,
  x: number,
  y: number
): string {
  return `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${service}/MapServer/tile/${z}/${y}/${x}`;
}

export function radarTileUrl(stampKey: string, z: number, x: number, y: number): string {
  return `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/ridge::USCOMP-N0Q-${stampKey}/${z}/${x}/${y}.png`;
}

export function drawTileLayer(
  ctx: CanvasRenderingContext2D,
  cache: RadarTileCache,
  layer: string,
  range: VisibleTileRange,
  alpha: number
): void {
  const { tileZ, tileSizePx, leftPx, topPx, minX, maxX, minY, maxY } = range;

  ctx.save();
  if (alpha !== 1) ctx.globalAlpha = alpha;

  for (let ty = minY; ty <= maxY; ty++) {
    const y0 = Math.round(ty * tileSizePx - topPx);
    const y1 = Math.round((ty + 1) * tileSizePx - topPx);
    const h = y1 - y0;
    if (h <= 0) continue;

    for (let tx = minX; tx <= maxX; tx++) {
      const x0 = Math.round(tx * tileSizePx - leftPx);
      const x1 = Math.round((tx + 1) * tileSizePx - leftPx);
      const w = x1 - x0;
      if (w <= 0) continue;

      const wrappedX = wrapTileX(tx, tileZ);
      const match = cache.getFallback(layer, tileZ, wrappedX, ty, MIN_TILE_ZOOM, MAX_TILE_ZOOM);
      if (!match) continue;

      if (match.kind === 'exact') {
        ctx.drawImage(match.img, x0, y0, w, h);
      } else if (match.kind === 'crop') {
        const iw = match.img.naturalWidth;
        const ih = match.img.naturalHeight;
        ctx.drawImage(
          match.img,
          match.sxRatio * iw,
          match.syRatio * ih,
          match.sizeRatio * iw,
          match.sizeRatio * ih,
          x0,
          y0,
          w,
          h
        );
      } else {
        for (const child of match.items) {
          const cx0 = Math.round((tx + child.ix * 0.5) * tileSizePx - leftPx);
          const cx1 = Math.round((tx + (child.ix + 1) * 0.5) * tileSizePx - leftPx);
          const cy0 = Math.round((ty + child.iy * 0.5) * tileSizePx - topPx);
          const cy1 = Math.round((ty + (child.iy + 1) * 0.5) * tileSizePx - topPx);
          if (cx1 > cx0 && cy1 > cy0) {
            ctx.drawImage(child.img, cx0, cy0, cx1 - cx0, cy1 - cy0);
          }
        }
      }
    }
  }

  ctx.restore();
}

export interface DrawRadarSceneParams {
  ctx: CanvasRenderingContext2D;
  cache: RadarTileCache;
  width: number;
  height: number;
  dpr: number;
  lat: number;
  lon: number;
  zoom: number;
  activeRadarLayer: string | null;
  data: WeatherCache;
  nowMs: number;
}

export function drawRadarScene({
  ctx,
  cache,
  width,
  height,
  dpr,
  lat,
  lon,
  zoom,
  activeRadarLayer,
  data,
  nowMs,
}: DrawRadarSceneParams): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#172735';
  ctx.fillRect(0, 0, width, height);

  const tileZ = chooseTileZoom(zoom);
  const range = getVisibleTileRange(lat, lon, zoom, width, height, tileZ, 0);

  drawTileLayer(ctx, cache, 'base', range, 1);
  if (activeRadarLayer) {
    drawTileLayer(ctx, cache, activeRadarLayer, range, RADAR_OPACITY);
  }
  drawTileLayer(ctx, cache, 'labels', range, 1);

  const { world, stations } = projectViewport(zoom, lat, lon, width, height, data, nowMs);
  const vectorScale = computeRadarVectorScale(width, height);

  // 1. 25 / 50 NM range rings around 50R
  const home = stations.find((s) => s.id === RADAR_AIRPORTS[0].id);
  if (home) {
    ctx.save();
    ctx.strokeStyle = '#b6cadd88';
    ctx.lineWidth = Math.max(1, vectorScale * 0.9);
    ctx.setLineDash([4 * vectorScale, 4 * vectorScale]);
    for (const nm of [25, 50]) {
      ctx.beginPath();
      ctx.arc(
        home.x,
        home.y,
        (nm * world) / (21600 * Math.cos((home.lat * Math.PI) / 180)),
        0,
        Math.PI * 2
      );
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2. Wind barbs (skip 50R — no on-field METAR)
  for (const s of stations) {
    if (s.id !== '50R') drawWindBarb(ctx, s.x, s.y, s.m, vectorScale);
  }

  // 3. Station dots
  ctx.save();
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 2.4 * vectorScale;
  for (const s of stations) {
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(s.x, s.y, 5.5 * vectorScale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
  }
  ctx.restore();

  // 4. Station labels
  ctx.save();
  ctx.font = `bold ${Math.round(11 * vectorScale)}px sans-serif`;
  ctx.strokeStyle = '#081827';
  ctx.lineWidth = 3 * vectorScale;
  ctx.lineJoin = 'round';
  for (const s of stations) {
    const pos = stationLabelPos(s, vectorScale);
    ctx.textAlign = pos.align;
    ctx.textBaseline = pos.baseline;
    ctx.fillStyle = s.color;
    ctx.strokeText(s.id, pos.x, pos.y);
    ctx.fillText(s.id, pos.x, pos.y);
  }
  ctx.restore();
}
