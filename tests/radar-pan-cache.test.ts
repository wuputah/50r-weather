import { describe, expect, it, vi } from 'vitest';
import {
  boxesOverlap,
  chooseTileZoom,
  computeDefaultRadarZoom,
  declutterStations,
  DEFAULT_RING_FILL_RATIO,
  DEFAULT_RING_RADIUS_NM,
  DEFAULT_TRAFFIC_RING_RADIUS_NM,
  distanceNm,
  formatMetarDisplayId,
  getDefaultRingRadiusNm,
  getVisibleTileRange,
  latToWorldY,
  layoutStationLabels,
  lonToWorldX,
  panCenterByDelta,
  projectViewport,
  RADAR_RANGE_RINGS_NM,
  worldXToLon,
  worldYToLat,
  zoomAroundPoint,
} from '~/lib/radarMath';
import { RadarTileCache, tileKey, type TileImageLike, type TileRequest } from '~/lib/radarTileCache';
import { drawRadarScene } from '~/lib/radarRenderer';
import type { WeatherCache } from '~/types/weather';

function fakeImg(w = 256, h = 256): TileImageLike {
  return { naturalWidth: w, naturalHeight: h };
}

describe('radar Mercator pan & zoom math', () => {
  it('round-trips geographic coordinates through Web Mercator pixels', () => {
    const world = 256 * 2 ** 9;
    const lat = 29.8503;
    const lon = -97.6724;
    const wx = lonToWorldX(lon, world);
    const wy = latToWorldY(lat, world);

    expect(worldXToLon(wx, world)).toBeCloseTo(lon, 10);
    expect(worldYToLat(wy, world)).toBeCloseTo(lat, 10);
  });

  it('pans map in drag direction and clamps to CONUS bounds', () => {
    // Dragging pointer right (+100px) pulls map right, shifting center west (more negative lon)
    // Dragging pointer down (+80px) pulls map down, shifting center north (higher lat)
    const moved = panCenterByDelta(29.8503, -97.6724, 8, 100, 80);
    expect(moved.lon).toBeLessThan(-97.6724);
    expect(moved.lat).toBeGreaterThan(29.8503);

    const clampedNW = panCenterByDelta(49.9, -124.9, 6, 5000, 5000);
    expect(clampedNW.lat).toBe(50);
    expect(clampedNW.lon).toBe(-125);

    const clampedSE = panCenterByDelta(20.1, -65.1, 6, -5000, -5000);
    expect(clampedSE.lat).toBe(20);
    expect(clampedSE.lon).toBe(-65);
  });

  it('keeps the geographic coordinate under the cursor pinned when zooming', () => {
    const W = 800;
    const H = 600;
    const cursorX = 620;
    const cursorY = 140;
    const startLat = 29.8503;
    const startLon = -97.6724;
    const startZoom = 8;

    const worldBefore = 256 * 2 ** startZoom;
    const targetLonBefore = worldXToLon(
      lonToWorldX(startLon, worldBefore) - W / 2 + cursorX,
      worldBefore
    );
    const targetLatBefore = worldYToLat(
      latToWorldY(startLat, worldBefore) - H / 2 + cursorY,
      worldBefore
    );

    const zoomed = zoomAroundPoint(startLat, startLon, startZoom, 9.5, cursorX, cursorY, W, H);
    expect(zoomed.zoom).toBe(9.5);

    const worldAfter = 256 * 2 ** zoomed.zoom;
    const targetLonAfter = worldXToLon(
      lonToWorldX(zoomed.lon, worldAfter) - W / 2 + cursorX,
      worldAfter
    );
    const targetLatAfter = worldYToLat(
      latToWorldY(zoomed.lat, worldAfter) - H / 2 + cursorY,
      worldAfter
    );

    expect(targetLonAfter).toBeCloseTo(targetLonBefore, 8);
    expect(targetLatAfter).toBeCloseTo(targetLatBefore, 8);
  });

  it('computes visible tile range and viewport station coordinates', () => {
    expect(chooseTileZoom(8.4)).toBe(8);
    expect(chooseTileZoom(8.6)).toBe(9);
    expect(chooseTileZoom(12)).toBe(12);

    const range = getVisibleTileRange(29.8503, -97.6724, 8, 800, 600, 8, 1);
    expect(range.minX).toBeLessThan(range.maxX);
    expect(range.minY).toBeGreaterThanOrEqual(0);
    expect(range.maxY).toBeLessThan(2 ** 8);

    const cache: WeatherCache = {};
    const proj = projectViewport(8.5, 29.8503, -97.6724, 800, 600, cache, 1_700_000_000_000);
    const home = proj.stations.find((s) => s.id === '50R');
    expect(home?.x).toBeCloseTo(400, 5);
    expect(home?.y).toBeCloseTo(300, 5);
  });

  it('scales default zoom to viewport size so the 100 NM ring fits cleanly on radar and 25 NM on traffic', () => {
    expect(DEFAULT_RING_RADIUS_NM).toBe(100);
    expect(DEFAULT_TRAFFIC_RING_RADIUS_NM).toBe(25);
    expect(getDefaultRingRadiusNm('radar')).toBe(100);
    expect(getDefaultRingRadiusNm('traffic')).toBe(25);
    expect(RADAR_RANGE_RINGS_NM).toEqual([25, 50, 100]);

    const smallZ = computeDefaultRadarZoom(480, 320, 29.8503);
    const mediumZ = computeDefaultRadarZoom(800, 520, 29.8503);
    const largeZ = computeDefaultRadarZoom(1280, 840, 29.8503);

    expect(smallZ).toBeLessThan(mediumZ);
    expect(mediumZ).toBeLessThan(largeZ);

    for (const [w, h, z] of [
      [480, 320, smallZ],
      [800, 520, mediumZ],
      [1280, 840, largeZ],
    ] as const) {
      const world = 256 * 2 ** z;
      const ringDiameterPx =
        (DEFAULT_RING_RADIUS_NM * 2 * world) / (21600 * Math.cos((29.8503 * Math.PI) / 180));
      expect(ringDiameterPx).toBeCloseTo(Math.min(w, h) * DEFAULT_RING_FILL_RATIO, 2);
      expect(ringDiameterPx).toBeLessThan(Math.min(w, h));

      const trafficZ = computeDefaultRadarZoom(w, h, 29.8503, getDefaultRingRadiusNm('traffic'));
      expect(trafficZ).toBeCloseTo(z + 2, 5);
      const trafficWorld = 256 * 2 ** trafficZ;
      const trafficRingDiameterPx =
        (DEFAULT_TRAFFIC_RING_RADIUS_NM * 2 * trafficWorld) /
        (21600 * Math.cos((29.8503 * Math.PI) / 180));
      expect(trafficRingDiameterPx).toBeCloseTo(Math.min(w, h) * DEFAULT_RING_FILL_RATIO, 2);
    }
  });

  it('places airport labels inside bounds without overlaps and prioritizes 50R when crowded', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = nowMs / 1000;
    const cache: WeatherCache = {
      metar: {
        fetched: nowSec,
        data: [
          { icaoId: 'KHYI', obsTime: nowSec - 120, fltCat: 'VFR', wdir: 180, wspd: 14 },
          { icaoId: 'KAUS', obsTime: nowSec - 120, fltCat: 'VFR', wdir: 190, wspd: 18, wgst: 24 },
          { icaoId: 'KSAT', obsTime: nowSec - 120, fltCat: 'VFR', wdir: 90, wspd: 12 },
          { icaoId: 'KSSF', obsTime: nowSec - 120, fltCat: 'VFR', wdir: 90, wspd: 10 },
        ],
      },
    };

    const W = 500;
    const H = 380;
    const proj = projectViewport(8.5, 29.8503, -97.6724, W, H, cache, nowMs);
    const layout = layoutStationLabels(proj.stations, W, H, 1);

    expect(layout.byId.has('50R')).toBe(true);
    for (let i = 0; i < layout.labels.length; i++) {
      const box = layout.labels[i].box;
      expect(box.x1).toBeGreaterThanOrEqual(4);
      expect(box.x2).toBeLessThanOrEqual(W - 4);
      expect(box.y1).toBeGreaterThanOrEqual(4);
      expect(box.y2).toBeLessThanOrEqual(H - 4);
      for (let j = i + 1; j < layout.labels.length; j++) {
        expect(boxesOverlap(box, layout.labels[j].box)).toBe(false);
      }
    }

    // Airport near right edge flips label inward instead of clipping
    const edgeLayout = layoutStationLabels(
      [
        {
          id: 'KGYB',
          lat: 30.1693,
          x: W - 12,
          y: 120,
          m: undefined,
          cat: 'Unknown',
          color: '#aab5bf',
        },
      ],
      W,
      H,
      1
    );
    const edgeLabel = edgeLayout.byId.get('KGYB');
    expect(edgeLabel).toBeDefined();
    expect(edgeLabel!.box.x2).toBeLessThanOrEqual(W - 4);
    expect(edgeLabel!.x).toBeLessThan(W - 12);

    // Ultra-wide zoom drops overlapping secondary labels while preserving 50R
    const crowdedProj = projectViewport(6, 29.8503, -97.6724, 300, 220, cache, nowMs);
    const crowdedLayout = layoutStationLabels(crowdedProj.stations, 300, 220, 0.85);
    expect(crowdedLayout.byId.has('50R')).toBe(true);
    expect(crowdedLayout.labels.length).toBeLessThan(crowdedProj.stations.length);
  });

  it('draws 25, 50, and 100 NM range rings around 50R in drawRadarScene', () => {
    const dashedArcRadii: number[] = [];
    const dashStack: boolean[] = [];
    let isDashed = false;
    const ctx = {
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(() => {
        dashStack.push(isDashed);
      }),
      restore: vi.fn(() => {
        isDashed = dashStack.pop() ?? false;
      }),
      setLineDash: vi.fn((pattern: number[]) => {
        isDashed = pattern.length > 0;
      }),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn((_x: number, _y: number, r: number) => {
        if (isDashed) dashedArcRadii.push(r);
      }),
      stroke: vi.fn(),
      fill: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
      strokeText: vi.fn(),
      fillText: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'miter',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;

    const cache = new RadarTileCache();
    const width = 800;
    const height = 520;
    const zoom = computeDefaultRadarZoom(width, height, 29.8503);

    drawRadarScene({
      ctx,
      cache,
      width,
      height,
      dpr: 1,
      lat: 29.8503,
      lon: -97.6724,
      zoom,
      activeRadarLayer: null,
      data: {},
      nowMs: 1_700_000_000_000,
    });

    expect(dashedArcRadii).toHaveLength(3);
    expect(dashedArcRadii[1]).toBeCloseTo(dashedArcRadii[0] * 2, 5);
    expect(dashedArcRadii[2]).toBeCloseTo(dashedArcRadii[0] * 4, 5);
    expect(dashedArcRadii[2] * 2).toBeCloseTo(Math.min(width, height) * DEFAULT_RING_FILL_RATIO, 2);
  });

  it('includes all METAR airports within 150 NM and excludes airports outside 150 NM', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = nowMs / 1000;
    expect(formatMetarDisplayId('KT82')).toBe('T82');
    expect(formatMetarDisplayId('K11R')).toBe('11R');
    expect(formatMetarDisplayId('KCLL')).toBe('KCLL');
    expect(distanceNm(29.8503, -97.6724, 30.5886, -96.3638)).toBeLessThan(100); // KCLL ~81 NM
    expect(distanceNm(29.8503, -97.6724, 31.6113, -97.2305)).toBeGreaterThan(100); // KACT ~108 NM
    expect(distanceNm(29.8503, -97.6724, 31.6113, -97.2305)).toBeLessThan(150);
    expect(distanceNm(29.8503, -97.6724, 32.8998, -97.0403)).toBeGreaterThan(150); // KDFW ~186 NM

    const cache: WeatherCache = {
      metar: {
        fetched: nowSec,
        data: [
          {
            icaoId: 'KCLL',
            obsTime: nowSec - 120,
            lat: 30.5886,
            lon: -96.3638,
            fltCat: 'VFR',
            wdir: 170,
            wspd: 11,
          },
          {
            icaoId: 'KACT',
            obsTime: nowSec - 120,
            lat: 31.6113,
            lon: -97.2305,
            fltCat: 'VFR',
            wdir: 180,
            wspd: 12,
          },
          {
            icaoId: 'KT82',
            obsTime: nowSec - 120,
            lat: 30.2433,
            lon: -98.9092,
            fltCat: 'MVFR',
            wdir: 190,
            wspd: 8,
          },
          {
            icaoId: 'KAUS',
            obsTime: nowSec - 120,
            lat: 30.1945,
            lon: -97.6699,
            fltCat: 'VFR',
          },
          {
            icaoId: 'KDFW',
            obsTime: nowSec - 120,
            lat: 32.8998,
            lon: -97.0403,
            fltCat: 'IFR',
          },
        ],
      },
    };

    const proj = projectViewport(6.7, 29.8503, -97.6724, 800, 600, cache, nowMs);
    const ids = proj.stations.map((s) => s.id);
    expect(ids).toContain('50R');
    expect(ids).toContain('KCLL');
    expect(ids).toContain('KACT');
    expect(ids).toContain('T82');
    expect(ids.filter((id) => id === 'KAUS')).toHaveLength(1);
    expect(ids).not.toContain('KDFW');
    expect(proj.stations.find((s) => s.id === 'KCLL')?.color).toBe('#00c853');
    expect(proj.stations.find((s) => s.id === 'T82')?.color).toBe('#2979ff');
  });

  it('uses viewport bounds when metarConus is loaded and declutters overlapping dots by priority', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = nowMs / 1000;
    const cache: WeatherCache = {
      metar: {
        fetched: nowSec,
        data: [
          {
            icaoId: 'KAUS',
            obsTime: nowSec - 60,
            lat: 30.1945,
            lon: -97.6699,
            fltCat: 'VFR',
            priority: 3,
          },
        ],
      },
      metarConus: {
        fetched: nowSec,
        data: [
          // Major hub outside 150 NM, inside zoom-5 viewport
          {
            icaoId: 'KDFW',
            obsTime: nowSec - 60,
            lat: 32.8998,
            lon: -97.0403,
            fltCat: 'IFR',
            priority: 0,
          },
          // Smaller airport sitting close to KDFW at zoom 5 (should be dropped in favor of KDFW)
          {
            icaoId: 'KFTW',
            obsTime: nowSec - 60,
            lat: 32.8198,
            lon: -97.3624,
            fltCat: 'VFR',
            priority: 6,
          },
          // Sparse distant airport well away from neighbors (should stay visible)
          {
            icaoId: 'KELP',
            obsTime: nowSec - 60,
            lat: 31.8072,
            lon: -106.3776,
            fltCat: 'VFR',
            priority: 2,
          },
        ],
      },
    };

    const proj = projectViewport(5, 31.5, -100, 900, 500, cache, nowMs);
    const ids = proj.stations.map((s) => s.id);
    expect(ids).toContain('KDFW');
    expect(ids).toContain('KELP');

    const decluttered = declutterStations(proj.stations, 900, 500, 5, 1);
    const keptIds = decluttered.map((s) => s.id);
    expect(keptIds).toContain('50R');
    expect(keptIds).toContain('KDFW');
    expect(keptIds).toContain('KELP');
    expect(keptIds).not.toContain('KFTW');

    // Critical local stations (KHYI/KAUS/KBAZ) stay visible at regional zooms (>= 6.5)
    // even when close to 50R on compact viewports
    const regionalCache: WeatherCache = {
      metar: {
        fetched: nowSec,
        data: [
          { icaoId: 'KHYI', obsTime: nowSec - 60, lat: 29.8936, lon: -97.8647, fltCat: 'VFR', priority: 4 },
          { icaoId: 'KAUS', obsTime: nowSec - 60, lat: 30.1945, lon: -97.6699, fltCat: 'VFR', priority: 3 },
          { icaoId: 'KBAZ', obsTime: nowSec - 60, lat: 29.7045, lon: -98.0422, fltCat: 'VFR', priority: 5 },
        ],
      },
    };
    const regionalProj = projectViewport(6.5, 29.8503, -97.6724, 480, 320, regionalCache, nowMs);
    const regionalKept = declutterStations(regionalProj.stations, 480, 320, 6.5, 1).map((s) => s.id);
    expect(regionalKept).toContain('50R');
    expect(regionalKept).toContain('KHYI');
    expect(regionalKept).toContain('KAUS');
    expect(regionalKept).toContain('KBAZ');
  });
});

describe('RadarTileCache', () => {
  it('enforces priority order, concurrency cap, and cancels dropped in-flight tiles', () => {
    const callbacks = new Map<string, (img: TileImageLike | null) => void>();
    const cancelledUrls: string[] = [];

    const cache = new RadarTileCache<TileImageLike>({
      maxConcurrent: 2,
      loader: (url, onDone) => {
        callbacks.set(url, onDone);
        return () => {
          cancelledUrls.push(url);
          callbacks.delete(url);
        };
      },
    });

    const req = (layer: string, x: number, priority: number): TileRequest => ({
      key: tileKey(layer, 8, x, 100),
      layer,
      z: 8,
      x,
      y: 100,
      url: `https://example.test/${layer}/${x}`,
      priority,
    });

    cache.syncDesired([req('radar', 1, 5), req('base', 2, 0), req('labels', 3, 1)]);

    // Only highest-priority 2 start immediately
    expect(cache.inFlightCount()).toBe(2);
    expect(cache.pendingCount()).toBe(1);
    expect(callbacks.has('https://example.test/base/2')).toBe(true);
    expect(callbacks.has('https://example.test/labels/3')).toBe(true);

    // Panning away drops queued + obsolete in-flight tiles cleanly
    cache.syncDesired([req('base', 9, 0)]);
    expect(cancelledUrls).toEqual([
      'https://example.test/base/2',
      'https://example.test/labels/3',
    ]);
    expect(cache.inFlightCount()).toBe(1);
    expect(callbacks.has('https://example.test/base/9')).toBe(true);

    callbacks.get('https://example.test/base/9')?.(fakeImg());
    expect(cache.getLoaded('base', 8, 9, 100)).not.toBeNull();
  });

  it('resolves ancestor crops and child tiles for smooth zoom fallback', () => {
    const cache = new RadarTileCache<TileImageLike>({
      loader: (_url, onDone) => {
        onDone(fakeImg());
        return () => {};
      },
    });

    const parentReq: TileRequest = {
      key: tileKey('base', 8, 50, 100),
      layer: 'base',
      z: 8,
      x: 50,
      y: 100,
      url: 'tile://parent',
      priority: 0,
    };
    cache.syncDesired([parentReq]);

    // Zoomed in +1 (z=9): child (101, 201) maps to bottom-right quadrant of (50, 100)
    const crop1 = cache.getFallback('base', 9, 101, 201, 6, 12);
    expect(crop1).toMatchObject({
      kind: 'crop',
      sxRatio: 0.5,
      syRatio: 0.5,
      sizeRatio: 0.5,
    });

    // Zoomed out -1 (z=7): parent (25, 50) finds loaded child (50, 100) at (ix=0, iy=0)
    const childMatch = cache.getFallback('base', 7, 25, 50, 6, 12);
    expect(childMatch?.kind).toBe('children');
    if (childMatch?.kind === 'children') {
      expect(childMatch.items).toHaveLength(1);
      expect(childMatch.items[0]).toMatchObject({ ix: 0, iy: 0 });
    }
  });

  it('evicts oldest LRU tiles and respects error retry cooldown', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    let failNext = true;
    const loader = vi.fn((_url: string, onDone: (img: TileImageLike | null) => void) => {
      onDone(failNext ? null : fakeImg());
      return () => {};
    });

    const cache = new RadarTileCache<TileImageLike>({
      maxEntries: 2,
      errorRetryMs: 10_000,
      loader,
    });

    const mk = (x: number): TileRequest => ({
      key: tileKey('radar', 8, x, 10),
      layer: 'radar',
      z: 8,
      x,
      y: 10,
      url: `tile://${x}`,
      priority: 0,
    });

    // Error cooldown prevents immediate re-request
    cache.syncDesired([mk(1)], Date.now());
    expect(loader).toHaveBeenCalledTimes(1);
    cache.syncDesired([mk(1)], Date.now() + 5_000);
    expect(loader).toHaveBeenCalledTimes(1);

    // Retry succeeds after cooldown
    failNext = false;
    cache.syncDesired([mk(1)], Date.now() + 10_000);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(cache.getLoaded('radar', 8, 1, 10)).not.toBeNull();

    // Load 2 more tiles with maxEntries = 2, keeping tile 1 hot via getLoaded
    cache.syncDesired([mk(2)], Date.now() + 10_000);
    expect(cache.getLoaded('radar', 8, 1, 10)).not.toBeNull();
    cache.syncDesired([mk(3)], Date.now() + 10_000);

    expect(cache.getLoaded('radar', 8, 2, 10)).toBeNull();
    expect(cache.getLoaded('radar', 8, 1, 10)).not.toBeNull();
    expect(cache.getLoaded('radar', 8, 3, 10)).not.toBeNull();

    vi.useRealTimers();
  });

  it('requests strictly visible viewport tiles when marginTiles = 0 and deduplicates repeated syncs', () => {
    const visible = getVisibleTileRange(29.8503, -97.6724, 8, 512, 512, 8, 0);
    const withMargin = getVisibleTileRange(29.8503, -97.6724, 8, 512, 512, 8, 1);

    const visibleCount = (visible.maxX - visible.minX + 1) * (visible.maxY - visible.minY + 1);
    const marginCount =
      (withMargin.maxX - withMargin.minX + 1) * (withMargin.maxY - withMargin.minY + 1);
    expect(visibleCount).toBeLessThan(marginCount);

    const loader = vi.fn((_url: string, onDone: (img: TileImageLike | null) => void) => {
      onDone(fakeImg());
      return () => {};
    });
    const cache = new RadarTileCache<TileImageLike>({ loader });

    const requests: TileRequest[] = [];
    for (let y = visible.minY; y <= visible.maxY; y++) {
      for (let x = visible.minX; x <= visible.maxX; x++) {
        requests.push({
          key: tileKey('radar-t0', visible.tileZ, x, y),
          layer: 'radar-t0',
          z: visible.tileZ,
          x,
          y,
          url: `tile://${x}/${y}`,
          priority: 1,
        });
      }
    }

    cache.syncDesired(requests);
    expect(loader).toHaveBeenCalledTimes(visibleCount);

    // Repeating syncDesired for already-loaded visible tiles triggers zero extra requests
    cache.syncDesired(requests);
    expect(loader).toHaveBeenCalledTimes(visibleCount);
  });
});
