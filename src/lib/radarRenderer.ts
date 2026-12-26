import usStateBorders from '~/assets/us-state-borders.json';
import { HOME_AIRPORT, NO_METAR_AIRPORT_NAMES, type AirportEntry } from '~/config/station';
import {
  chooseTileZoom,
  computeRadarVectorScale,
  declutterStations,
  drawWindBarb,
  getVisibleTileRange,
  latToWorldY,
  layoutStationLabels,
  layoutTrafficLabels,
  lonToWorldX,
  MAX_TILE_ZOOM,
  MIN_TILE_ZOOM,
  projectAircraft,
  projectSigmets,
  projectTfrs,
  projectViewport,
  RADAR_RANGE_RINGS_NM,
  STATION_VECTOR_SCALE,
  stationLabelFontPx,
  trafficLabelFontPx,
  type ProjectedAircraft,
  type ScreenBox,
  type VisibleTileRange,
} from '~/lib/radarMath';
import { RadarTileCache, wrapTileX } from '~/lib/radarTileCache';
import type { TrafficFilterMode, TrafficSnapshot } from '~/types/traffic';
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

function drawAircraftGlyph(
  ctx: CanvasRenderingContext2D,
  p: ProjectedAircraft,
  scale: number
): void {
  const s = (p.ac.onGround ? 0.72 : p.isLowAlt ? 1 : 0.86) * scale;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 4;

  if (!p.ac.onGround && p.ac.trackDeg !== null) {
    ctx.rotate((p.ac.trackDeg * Math.PI) / 180);
    ctx.beginPath();
    ctx.moveTo(0, -4.6 * s);
    ctx.lineTo(3.5 * s, 3.5 * s);
    ctx.lineTo(0, 1.5 * s);
    ctx.lineTo(-3.5 * s, 3.5 * s);
    ctx.closePath();
  } else {
    const r = 2.7 * s;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(r, 0);
    ctx.lineTo(0, r);
    ctx.lineTo(-r, 0);
    ctx.closePath();
  }

  ctx.strokeStyle = '#081827';
  ctx.lineWidth = 1.9 * scale;
  ctx.stroke();
  ctx.fillStyle = p.color;
  ctx.fill();
  ctx.restore();
}

function drawTrafficLayer(
  ctx: CanvasRenderingContext2D,
  projected: ProjectedAircraft[],
  baseOccupied: readonly ScreenBox[],
  width: number,
  height: number,
  zoom: number,
  scale: number
): void {
  if (!projected.length) return;

  for (const p of projected) {
    drawAircraftGlyph(ctx, p, scale);
  }

  ctx.save();
  ctx.font = `600 ${trafficLabelFontPx(scale)}px sans-serif`;
  ctx.strokeStyle = '#081827';
  ctx.lineWidth = 2.6 * scale;
  ctx.lineJoin = 'round';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  const placed = layoutTrafficLabels(
    projected,
    baseOccupied,
    width,
    height,
    zoom,
    scale,
    (text) => ctx.measureText(text).width
  );

  for (const item of placed) {
    ctx.fillStyle = item.p.isLowAlt ? '#d7f6ff' : '#b2cee6';
    ctx.strokeText(item.line1, item.x, item.y);
    ctx.fillText(item.line1, item.x, item.y);
    if (item.line2) {
      ctx.strokeText(item.line2, item.x, item.y + item.lineH);
      ctx.fillText(item.line2, item.x, item.y + item.lineH);
    }
  }

  ctx.restore();
}

function drawPolygonLayer(
  ctx: CanvasRenderingContext2D,
  items: ReadonlyArray<{ rings: Array<Array<{ x: number; y: number }>> }>,
  fillStyle: string,
  strokeStyle: string,
  lineWidth: number
): void {
  if (!items.length) return;

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.fillStyle = fillStyle;
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;

  for (const item of items) {
    ctx.beginPath();
    for (const ring of item.rings) {
      if (ring.length < 3) continue;
      ctx.moveTo(ring[0].x, ring[0].y);
      for (let i = 1; i < ring.length; i++) {
        ctx.lineTo(ring[i].x, ring[i].y);
      }
      ctx.closePath();
    }

    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

interface StateBorderRing {
  points: ReadonlyArray<ReadonlyArray<number>>;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

const STATE_BORDER_RINGS: StateBorderRing[] = usStateBorders.map((points) => {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of points) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { points, minLon, maxLon, minLat, maxLat };
});

function drawStateBorders(
  ctx: CanvasRenderingContext2D,
  world: number,
  left: number,
  top: number,
  width: number,
  height: number,
  vectorScale: number
): void {
  if (width <= 0 || height <= 0) return;

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(200, 218, 240, 0.58)';
  ctx.lineWidth = Math.max(1.1, Math.min(2.0, vectorScale * 1.15));
  ctx.beginPath();

  for (const ring of STATE_BORDER_RINGS) {
    const x1 = lonToWorldX(ring.minLon, world) - left;
    const x2 = lonToWorldX(ring.maxLon, world) - left;
    const y1 = latToWorldY(ring.maxLat, world) - top;
    const y2 = latToWorldY(ring.minLat, world) - top;
    if (x2 < 0 || x1 > width || y2 < 0 || y1 > height) continue;

    const pts = ring.points;
    if (pts.length < 2) continue;
    ctx.moveTo(lonToWorldX(pts[0][0], world) - left, latToWorldY(pts[0][1], world) - top);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(lonToWorldX(pts[i][0], world) - left, latToWorldY(pts[i][1], world) - top);
    }
    ctx.closePath();
  }

  ctx.stroke();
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
  traffic?: TrafficSnapshot | null;
  trafficEnabled?: boolean;
  trafficFilter?: TrafficFilterMode;
  trafficNowMs?: number;
  activeAirport?: AirportEntry;
  hideStationIds?: ReadonlySet<string>;
  airports?: readonly AirportEntry[];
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
  traffic = null,
  trafficEnabled = false,
  trafficFilter = 'low',
  trafficNowMs = Date.now(),
  activeAirport,
  hideStationIds,
  airports,
}: DrawRadarSceneParams): void {
  const ringAnchor = activeAirport ?? HOME_AIRPORT;
  const activeAirportId = ringAnchor.id;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#172735';
  ctx.fillRect(0, 0, width, height);

  const tileZ = chooseTileZoom(zoom);
  const range = getVisibleTileRange(lat, lon, zoom, width, height, tileZ, 0);

  drawTileLayer(ctx, cache, 'base', range, 1);
  if (activeRadarLayer) {
    drawTileLayer(ctx, cache, activeRadarLayer, range, RADAR_OPACITY);
  }

  const { world, left, top, stations: rawStations } = projectViewport(
    zoom,
    lat,
    lon,
    width,
    height,
    data,
    nowMs,
    { activeAirport: ringAnchor, hideStationIds, airports }
  );
  const vectorScale = computeRadarVectorScale(width, height);
  const stationScale = vectorScale * STATION_VECTOR_SCALE;
  const stations = declutterStations(
    rawStations,
    width,
    height,
    zoom,
    vectorScale,
    activeAirportId
  );

  // 0a. Crisp US state borders (above basemap & radar, below advisories/rings/stations)
  drawStateBorders(ctx, world, left, top, width, height, vectorScale);

  // 0b. Active SIGMET and TFR polygons (below range rings, traffic, and station markers)
  drawPolygonLayer(
    ctx,
    projectSigmets(zoom, lat, lon, width, height, data, nowMs),
    'rgba(139, 0, 0, 0.09)',
    '#8b0000',
    Math.max(1, 1.2 * vectorScale)
  );
  drawPolygonLayer(
    ctx,
    projectTfrs(zoom, lat, lon, width, height, data, nowMs),
    'rgba(255, 138, 61, 0.14)',
    '#ff8a3d',
    Math.max(1.2, 1.4 * vectorScale)
  );

  // 1. 25 / 50 / 100 NM range rings around active airport
  const ringCenterX = lonToWorldX(ringAnchor.lon, world) - left;
  const ringCenterY = latToWorldY(ringAnchor.lat, world) - top;
  const ringCosLat = Math.max(0.1, Math.cos((ringAnchor.lat * Math.PI) / 180));
  ctx.save();
  ctx.strokeStyle = '#b6cadd88';
  ctx.lineWidth = Math.max(1, vectorScale * 0.9);
  ctx.setLineDash([4 * vectorScale, 4 * vectorScale]);
  for (const nm of RADAR_RANGE_RINGS_NM) {
    ctx.beginPath();
    ctx.arc(
      ringCenterX,
      ringCenterY,
      (nm * world) / (21600 * ringCosLat),
      0,
      Math.PI * 2
    );
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  const stationFont = `bold ${stationLabelFontPx(stationScale)}px sans-serif`;
  ctx.font = stationFont;
  const stationLayout = layoutStationLabels(
    stations,
    width,
    height,
    stationScale,
    (text) => ctx.measureText(text).width,
    activeAirportId
  );
  ctx.restore();

  // 2. ADS-B traffic layer (drawn below station markers so airports stay legible)
  if (trafficEnabled && traffic?.aircraft.length) {
    const projectedAc = projectAircraft(
      zoom,
      lat,
      lon,
      width,
      height,
      traffic,
      trafficFilter,
      trafficNowMs
    );
    drawTrafficLayer(ctx, projectedAc, stationLayout.occupied, width, height, zoom, vectorScale);
  }

  // 3. Wind barbs (skip airports without on-field METARs)
  for (const s of stations) {
    if (!s.isPublicNoMetar && !(s.id in NO_METAR_AIRPORT_NAMES)) {
      drawWindBarb(ctx, s.x, s.y, s.m, stationScale);
    }
  }

  // 4. Station dots (smaller yellow dots for zoomed-in public fields without weather)
  ctx.save();
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 2.4 * stationScale;
  for (const s of stations) {
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(s.x, s.y, (s.isPublicNoMetar ? 4.2 : 5.5) * stationScale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
  }
  ctx.restore();

  // 5. Smart non-overlapping station labels
  ctx.save();
  ctx.font = stationFont;
  ctx.strokeStyle = '#081827';
  ctx.lineWidth = 3 * stationScale;
  ctx.lineJoin = 'round';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  for (const label of stationLayout.labels) {
    ctx.fillStyle = label.s.color;
    ctx.strokeText(label.s.id, label.x, label.y);
    ctx.fillText(label.s.id, label.x, label.y);
  }
  ctx.restore();
}
