import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FormattedReport } from '~/components/RawReportsSection';
import {
  ADSB_STALE_MS,
  HOME_AIRPORT,
  NO_METAR_AIRPORT_NAMES,
  type AirportEntry,
} from '~/config/station';
import { useTraffic } from '~/hooks/useTraffic';
import { getActiveSigmets, getActiveTfrs, type ActiveSigmet, type ActiveTfr } from '~/lib/advisories';
import { buildAwcUrlForAirport, isHomeAirport } from '~/lib/airportSearch';
import { useAircraftPhoto } from '~/lib/aircraftPhotos';
import { lookupAircraftDescription } from '~/lib/aircraftTypes';
import {
  chooseTileZoom,
  clampRadarCenter,
  clampRadarZoom,
  computeDefaultRadarZoom,
  DEFAULT_RADAR_ZOOM,
  distanceNm,
  findHoveredTarget,
  getDefaultRingRadiusNm,
  getVisibleTileRange,
  panCenterByDelta,
  RADAR_RANGE_RINGS_NM,
  zoomAroundPoint,
  type HoveredRadarHit,
  type MapLayerMode,
  type VisibleTileRange,
} from '~/lib/radarMath';
import { drawRadarScene, esriTileUrl, radarTileUrl } from '~/lib/radarRenderer';
import { RadarTileCache, tileKey, wrapTileX, type TileRequest } from '~/lib/radarTileCache';
import { fresh, localTime, tzAbbr } from '~/lib/time';
import {
  filterTrafficAircraft,
  formatAircraftAltitudeFull,
  formatVerticalRate,
} from '~/lib/traffic';
import type { TrafficAircraft, TrafficFilterMode, TrafficSnapshot } from '~/types/traffic';
import type { WeatherCache } from '~/types/weather';

const IDLE_RESET_TIMEOUT_MS = 5 * 60 * 1000;
const RADAR_STALE_MS = 5_400_000;
const RADAR_TRAFFIC_CYCLE_MS = 30_000;
const TRAFFIC_PREFETCH_MS = 1_500; // Catch the 1s-remaining tick despite setInterval jitter
const ZOOM_TWEEN_MS = 180;
const HOME_TWEEN_MS = 240;
const INERTIA_TAU_MS = 140;
const INERTIA_MIN_SPEED = 0.03;

interface RadarFrameSpec {
  key: string;
  layer: string;
  t: Date;
}

interface CameraState {
  lat: number;
  lon: number;
  zoom: number;
}

type CameraAnim =
  | {
      kind: 'inertia';
      vx: number;
      vy: number;
      lastTime: number;
    }
  | {
      kind: 'zoom';
      startLat: number;
      startLon: number;
      startZoom: number;
      targetZoom: number;
      anchorX: number;
      anchorY: number;
      startTime: number;
      durationMs: number;
    }
  | {
      kind: 'panTo';
      startLat: number;
      startLon: number;
      startZoom: number;
      targetLat: number;
      targetLon: number;
      targetZoom: number;
      startTime: number;
      durationMs: number;
    };

interface RadarPanelProps {
  data: WeatherCache;
  nowMs: number;
  activeAirport?: AirportEntry;
  airports?: readonly AirportEntry[];
  mock?: string;
  sleepActive: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onCollapse: () => void;
  onSelectAirport?: (airport: AirportEntry) => void;
  onIdleReset?: () => void;
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

function clearZoomStorage(): void {
  try {
    localStorage.setItem('radarZoomDefault', 'auto');
    localStorage.removeItem('radarZoom');
  } catch {
    // Ignore storage access errors
  }
}

function saveZoomStorage(z: number): void {
  try {
    const rounded = Math.round(clampRadarZoom(z) * 100) / 100;
    localStorage.setItem('radarZoomDefault', 'auto');
    localStorage.setItem('radarZoom', String(rounded));
  } catch {
    // Ignore storage access errors
  }
}

function saveTrafficFilter(filter: TrafficFilterMode): void {
  try {
    localStorage.setItem('radarTrafficFilter', filter);
  } catch {
    // Ignore storage access errors
  }
}

export function RadarPanel({
  data,
  nowMs,
  activeAirport = HOME_AIRPORT,
  airports = [],
  mock,
  sleepActive,
  expanded,
  onToggleExpand,
  onCollapse,
  onSelectAirport,
  onIdleReset,
}: RadarPanelProps) {
  const [awcMode, setAwcMode] = useState(false);
  const [paused, setPaused] = useState(false);
  const [activeLayer, setActiveLayer] = useState<MapLayerMode>('radar');
  const [autoCycle, setAutoCycle] = useState(true);
  const [prefetchTraffic, setPrefetchTraffic] = useState(false);
  const [phaseCountdownSec, setPhaseCountdownSec] = useState(RADAR_TRAFFIC_CYCLE_MS / 1000);
  const [trafficFilter, setTrafficFilter] = useState<TrafficFilterMode>('low');
  const [stampText, setStampText] = useState('Loading radar…');
  const [hoveredHit, setHoveredHit] = useState<HoveredRadarHit | null>(null);
  const [selectedTfr, setSelectedTfr] = useState<ActiveTfr | null>(null);
  const [selectedSigmet, setSelectedSigmet] = useState<ActiveSigmet | null>(null);
  const pinnedHitRef = useRef(false);

  const trafficSupported = Boolean(activeAirport.supportsTraffic);
  const hideStationIds = useMemo(() => {
    if (isHomeAirport(activeAirport)) return undefined;
    const activeId = activeAirport.id.trim().toUpperCase();
    const hidden = new Set<string>();
    for (const id of Object.keys(NO_METAR_AIRPORT_NAMES)) {
      if (id !== activeId) hidden.add(id);
    }
    return hidden.size > 0 ? hidden : undefined;
  }, [activeAirport]);
  const effectiveLayer: MapLayerMode = trafficSupported ? activeLayer : 'radar';
  const awcUrl = useMemo(() => buildAwcUrlForAirport(activeAirport, 8), [activeAirport]);

  const traffic = useTraffic({
    enabled: trafficSupported,
    paused:
      !trafficSupported ||
      awcMode ||
      sleepActive ||
      (effectiveLayer !== 'traffic' && !prefetchTraffic),
    mock,
  });

  const boxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);

  const dataRef = useRef(data);
  dataRef.current = data;

  const nowMsRef = useRef(nowMs);
  nowMsRef.current = nowMs;

  const activeAirportRef = useRef<AirportEntry>(activeAirport);
  activeAirportRef.current = activeAirport;

  const hideStationIdsRef = useRef<ReadonlySet<string> | undefined>(hideStationIds);
  hideStationIdsRef.current = hideStationIds;

  const trafficSupportedRef = useRef(trafficSupported);
  trafficSupportedRef.current = trafficSupported;

  const trafficRef = useRef<TrafficSnapshot | null>(traffic);
  trafficRef.current = traffic;

  const activeLayerRef = useRef<MapLayerMode>(effectiveLayer);
  activeLayerRef.current = effectiveLayer;
  const prevLayerRef = useRef<MapLayerMode>(effectiveLayer);
  const prevAirportIdRef = useRef<string>(activeAirport.id);

  const trafficFilterRef = useRef<TrafficFilterMode>(trafficFilter);
  trafficFilterRef.current = trafficFilter;

  const phaseStartMsRef = useRef<number>(Date.now());

  const awcModeRef = useRef(awcMode);
  awcModeRef.current = awcMode;

  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const onCollapseRef = useRef(onCollapse);
  onCollapseRef.current = onCollapse;

  const onIdleResetRef = useRef(onIdleReset);
  onIdleResetRef.current = onIdleReset;

  const onSelectAirportRef = useRef(onSelectAirport);
  onSelectAirportRef.current = onSelectAirport;

  const airportsRef = useRef(airports);
  airportsRef.current = airports;

  const cameraRef = useRef<CameraState>({
    lat: activeAirport.lat,
    lon: activeAirport.lon,
    zoom: DEFAULT_RADAR_ZOOM,
  });
  const autoZoomRef = useRef(true);
  const viewportRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 0,
    height: 0,
    dpr: 1,
  });

  const tileCacheRef = useRef<RadarTileCache | null>(null);
  const frameIndexRef = useRef(0);
  const lastActivityRef = useRef<number>(Date.now());
  const lastSyncSigRef = useRef<string | null>(null);
  const lastErrorRetryCheckRef = useRef<number>(0);
  const drawRafRef = useRef<number | null>(null);
  const animRafRef = useRef<number | null>(null);
  const animStateRef = useRef<CameraAnim | null>(null);

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const velocitySamplesRef = useRef<Array<{ t: number; x: number; y: number }>>([]);
  const dragDistanceRef = useRef(0);
  const wasDraggedRef = useRef(false);
  const saveZoomTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const radarMeta = fresh(data, 'radar', 1800, nowMs);
  const radarValidStr = radarMeta?.meta?.valid;
  const radarStamp = radarValidStr ? Date.parse(radarValidStr) : NaN;
  const metarFetched = data.metar?.fetched;
  const radarIsValid = Number.isFinite(radarStamp) && nowMs - radarStamp <= 1_800_000;

  const radarFrames = useMemo<RadarFrameSpec[]>(() => {
    if (!radarIsValid) return [];
    const list: RadarFrameSpec[] = [];
    for (let i = 12; i >= 0; i--) {
      const t = new Date(radarStamp - i * 300_000);
      const key = t.toISOString().slice(0, 16).replace(/[-T:]/g, '');
      list.push({ key, layer: `radar-${key}`, t });
    }
    return list;
  }, [radarIsValid, radarStamp]);

  const radarFramesRef = useRef<RadarFrameSpec[]>(radarFrames);
  radarFramesRef.current = radarFrames;

  const radarValidRef = useRef(radarIsValid);
  radarValidRef.current = radarIsValid;

  const markActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
  }, []);

  const clearHoveredHit = useCallback(() => {
    pinnedHitRef.current = false;
    setHoveredHit((prev) => (prev === null ? prev : null));
  }, []);

  const updateHoveredHit = useCallback((hit: HoveredRadarHit | null) => {
    setHoveredHit((prev) => {
      if (prev === null && hit === null) return prev;
      if (
        prev &&
        hit &&
        prev.kind === hit.kind &&
        Math.abs(prev.boxX - hit.boxX) < 0.5 &&
        Math.abs(prev.boxY - hit.boxY) < 0.5
      ) {
        if (
          prev.kind === 'station' &&
          hit.kind === 'station' &&
          prev.s.id === hit.s.id &&
          prev.s.m?.obsTime === hit.s.m?.obsTime
        ) {
          return prev;
        }
        if (
          prev.kind === 'aircraft' &&
          hit.kind === 'aircraft' &&
          prev.ac.hex === hit.ac.hex &&
          prev.ac.altFt === hit.ac.altFt &&
          prev.ac.gsKt === hit.ac.gsKt &&
          prev.ac.trackDeg === hit.ac.trackDeg
        ) {
          return prev;
        }
      }
      return hit;
    });
  }, []);

  const scheduleSaveZoom = useCallback((z: number) => {
    if (saveZoomTimerRef.current) clearTimeout(saveZoomTimerRef.current);
    saveZoomTimerRef.current = setTimeout(() => {
      saveZoomStorage(z);
    }, 180);
  }, []);

  const getActiveFrame = useCallback((): { frame: RadarFrameSpec | null; index: number } => {
    const frames = radarFramesRef.current;
    if (!radarValidRef.current || !frames.length) return { frame: null, index: 0 };
    const idx =
      activeLayerRef.current === 'traffic' || pausedRef.current
        ? frames.length - 1
        : ((frameIndexRef.current % frames.length) + frames.length) % frames.length;
    return { frame: frames[idx] ?? null, index: idx };
  }, []);

  const updateStamp = useCallback(() => {
    if (awcModeRef.current) return;

    if (activeLayerRef.current === 'traffic') {
      const t = trafficRef.current;
      if (t?.error && !t.aircraft.length) {
        setStampText('ADS-B traffic unavailable • retrying');
        return;
      }
      const now = Date.now();
      if (!t || t.fetchedMs <= 0 || now - t.fetchedMs > ADSB_STALE_MS) {
        setStampText('Loading ADS-B traffic…');
        return;
      }
      const count = filterTrafficAircraft(
        t.aircraft,
        trafficFilterRef.current,
        cameraRef.current.zoom
      ).length;
      const scope = trafficFilterRef.current === 'low' ? "≤ 12k'" : 'all alt';
      const fetchedDate = new Date(t.fetchedMs);
      setStampText(
        `ADS-B · ${count} shown (${scope}) · ${localTime(fetchedDate)} ${tzAbbr(fetchedDate)}`
      );
      return;
    }

    const frames = radarFramesRef.current;
    const { frame } = getActiveFrame();
    if (!radarValidRef.current || !frame || !frames.length) {
      setStampText('Radar unavailable or stale');
      return;
    }
    if (Date.now() - frame.t.getTime() > RADAR_STALE_MS) {
      setStampText('Radar stale');
      return;
    }

    const cache = tileCacheRef.current;
    const { width, height } = viewportRef.current;
    if (cache && width > 0 && height > 0) {
      const cam = cameraRef.current;
      const range = getVisibleTileRange(cam.lat, cam.lon, cam.zoom, width, height);
      const stats = cache.getLayerStats(
        frame.layer,
        range.tileZ,
        range.minX,
        range.maxX,
        range.minY,
        range.maxY
      );
      if (stats.total > 0 && stats.loaded === 0 && stats.loading === 0 && stats.errored === stats.total) {
        setStampText('Radar tiles unavailable');
        return;
      }
    }

    const latest = frames[frames.length - 1].t;
    setStampText(
      `${localTime(frame.t)} ${tzAbbr(frame.t)} • frame | latest ${localTime(latest)} ${tzAbbr(latest)}`
    );
  }, [getActiveFrame]);

  const syncTiles = useCallback(
    (force = false) => {
      if (awcModeRef.current) return;
      const cache = tileCacheRef.current;
      const { width, height } = viewportRef.current;
      if (!cache || width <= 0 || height <= 0) return;

      const cam = cameraRef.current;
      const tileZ = chooseTileZoom(cam.zoom);
      const range = getVisibleTileRange(cam.lat, cam.lon, cam.zoom, width, height, tileZ, 0);

      const frames = radarFramesRef.current;
      const { frame: activeFrame, index: activeIdx } = getActiveFrame();
      const activeNotStale =
        radarValidRef.current &&
        activeFrame !== null &&
        Date.now() - activeFrame.t.getTime() <= RADAR_STALE_MS;

      const showRadar = activeLayerRef.current === 'radar';
      const framesSig = frames.length ? frames[frames.length - 1].key : 'none';
      const modeSig = !showRadar
        ? `traffic:${activeFrame?.key ?? 'none'}`
        : pausedRef.current
          ? `paused:${activeFrame?.key ?? 'none'}`
          : 'play';
      const sig = [
        tileZ,
        range.minX,
        range.maxX,
        range.minY,
        range.maxY,
        activeNotStale ? framesSig : 'stale',
        modeSig,
      ].join('|');

      const now = Date.now();
      const dueErrorRetry =
        now - lastErrorRetryCheckRef.current >= 60_000 && cache.hasDueErrors(now);
      if (!force && !dueErrorRetry && lastSyncSigRef.current === sig) return;
      if (dueErrorRetry) lastErrorRetryCheckRef.current = now;
      lastSyncSigRef.current = sig;

      const requests: TileRequest[] = [];
      const pushGrid = (
        layer: string,
        r: VisibleTileRange,
        priority: number,
        urlBuilder: (x: number, y: number) => string
      ) => {
        for (let y = r.minY; y <= r.maxY; y++) {
          for (let x = r.minX; x <= r.maxX; x++) {
            const wx = wrapTileX(x, tileZ);
            requests.push({
              key: tileKey(layer, tileZ, wx, y),
              layer,
              z: tileZ,
              x: wx,
              y,
              url: urlBuilder(wx, y),
              priority,
            });
          }
        }
      };

      pushGrid('base', range, 0, (x, y) => esriTileUrl('World_Dark_Gray_Base', tileZ, x, y));

      if (activeNotStale && activeFrame) {
        pushGrid(activeFrame.layer, range, 1, (x, y) => radarTileUrl(activeFrame.key, tileZ, x, y));

        // Prefetch remaining visible radar timestamps in playback order (skipped while paused or in traffic mode)
        if (showRadar && !pausedRef.current) {
          for (let offset = 1; offset < frames.length; offset++) {
            const f = frames[(activeIdx + offset) % frames.length];
            if (Date.now() - f.t.getTime() > RADAR_STALE_MS) continue;
            pushGrid(f.layer, range, 2 + offset, (x, y) => radarTileUrl(f.key, tileZ, x, y));
          }
        }
      }

      cache.syncDesired(requests);
    },
    [getActiveFrame]
  );

  const scheduleSyncTiles = useCallback(
    (delayMs = 180) => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(() => {
        syncTimerRef.current = null;
        syncTiles(false);
      }, delayMs);
    },
    [syncTiles]
  );

  const drawNow = useCallback(() => {
    const canvas = canvasRef.current;
    const cache = tileCacheRef.current;
    const { width, height, dpr } = viewportRef.current;
    if (!canvas || !cache || width <= 0 || height <= 0 || awcModeRef.current) return;

    const targetW = Math.max(1, Math.round(width * dpr));
    const targetH = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const showRadar = activeLayerRef.current === 'radar';
    const { frame } = getActiveFrame();
    const activeRadarLayer =
      radarValidRef.current && frame && Date.now() - frame.t.getTime() <= RADAR_STALE_MS
        ? frame.layer
        : null;

    const cam = cameraRef.current;
    drawRadarScene({
      ctx,
      cache,
      width,
      height,
      dpr,
      lat: cam.lat,
      lon: cam.lon,
      zoom: cam.zoom,
      activeRadarLayer,
      data: dataRef.current,
      nowMs: nowMsRef.current,
      traffic: trafficRef.current,
      trafficEnabled: trafficSupportedRef.current && !showRadar,
      trafficFilter: trafficFilterRef.current,
      trafficNowMs: Date.now(),
      activeAirport: activeAirportRef.current,
      hideStationIds: hideStationIdsRef.current,
      airports: airportsRef.current,
    });
  }, [getActiveFrame]);

  const scheduleDraw = useCallback(() => {
    if (drawRafRef.current !== null) return;
    drawRafRef.current = requestAnimationFrame(() => {
      drawRafRef.current = null;
      drawNow();
    });
  }, [drawNow]);

  const stopCameraAnim = useCallback(() => {
    animStateRef.current = null;
    if (animRafRef.current !== null) {
      cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
    }
  }, []);

  const startCameraAnim = useCallback(
    (anim: CameraAnim) => {
      stopCameraAnim();
      animStateRef.current = anim;

      const step = (now: number) => {
        const current = animStateRef.current;
        if (!current) {
          animRafRef.current = null;
          return;
        }

        const { width: W, height: H } = viewportRef.current;
        if (current.kind === 'inertia') {
          const dt = Math.min(48, Math.max(0, now - current.lastTime));
          current.lastTime = now;

          const prevLat = cameraRef.current.lat;
          const prevLon = cameraRef.current.lon;
          const next = panCenterByDelta(
            prevLat,
            prevLon,
            cameraRef.current.zoom,
            current.vx * dt,
            current.vy * dt
          );
          cameraRef.current = { ...cameraRef.current, lat: next.lat, lon: next.lon };

          const decay = Math.exp(-dt / INERTIA_TAU_MS);
          current.vx *= decay;
          current.vy *= decay;

          const stalled = next.lat === prevLat && next.lon === prevLon;
          drawNow();

          if (stalled || Math.hypot(current.vx, current.vy) < INERTIA_MIN_SPEED) {
            animStateRef.current = null;
            animRafRef.current = null;
            if (syncTimerRef.current) {
              clearTimeout(syncTimerRef.current);
              syncTimerRef.current = null;
            }
            syncTiles();
            return;
          }
          scheduleSyncTiles();
        } else if (current.kind === 'zoom') {
          const raw = Math.min(1, (now - current.startTime) / current.durationMs);
          const eased = easeOutCubic(raw);
          const curZoom = current.startZoom + (current.targetZoom - current.startZoom) * eased;
          cameraRef.current = zoomAroundPoint(
            current.startLat,
            current.startLon,
            current.startZoom,
            curZoom,
            current.anchorX,
            current.anchorY,
            W,
            H
          );
          drawNow();

          if (raw >= 1) {
            animStateRef.current = null;
            animRafRef.current = null;
            if (!autoZoomRef.current) {
              saveZoomStorage(cameraRef.current.zoom);
            }
            if (syncTimerRef.current) {
              clearTimeout(syncTimerRef.current);
              syncTimerRef.current = null;
            }
            syncTiles();
            return;
          }
          scheduleSyncTiles();
        } else {
          const raw = Math.min(1, (now - current.startTime) / current.durationMs);
          const eased = easeOutCubic(raw);
          const clamped = clampRadarCenter(
            current.startLat + (current.targetLat - current.startLat) * eased,
            current.startLon + (current.targetLon - current.startLon) * eased
          );
          cameraRef.current = {
            lat: clamped.lat,
            lon: clamped.lon,
            zoom: clampRadarZoom(
              current.startZoom + (current.targetZoom - current.startZoom) * eased
            ),
          };
          drawNow();

          if (raw >= 1) {
            animStateRef.current = null;
            animRafRef.current = null;
            if (!autoZoomRef.current) {
              saveZoomStorage(cameraRef.current.zoom);
            }
            if (syncTimerRef.current) {
              clearTimeout(syncTimerRef.current);
              syncTimerRef.current = null;
            }
            syncTiles();
            return;
          }
          scheduleSyncTiles();
        }

        animRafRef.current = requestAnimationFrame(step);
      };

      animRafRef.current = requestAnimationFrame(step);
    },
    [drawNow, scheduleSyncTiles, stopCameraAnim, syncTiles]
  );

  const zoomBy = useCallback(
    (delta: number, anchorX?: number, anchorY?: number) => {
      markActivity();
      setHoveredHit(null);
      const { width: W, height: H } = viewportRef.current;
      const ax = anchorX ?? W / 2;
      const ay = anchorY ?? H / 2;

      const curAnim = animStateRef.current;
      const baseZoom = curAnim?.kind === 'zoom' ? curAnim.targetZoom : cameraRef.current.zoom;
      const targetZoom = clampRadarZoom(baseZoom + delta);
      autoZoomRef.current = false;
      scheduleSaveZoom(targetZoom);
      if (targetZoom === cameraRef.current.zoom) return;

      startCameraAnim({
        kind: 'zoom',
        startLat: cameraRef.current.lat,
        startLon: cameraRef.current.lon,
        startZoom: cameraRef.current.zoom,
        targetZoom,
        anchorX: ax,
        anchorY: ay,
        startTime: performance.now(),
        durationMs: ZOOM_TWEEN_MS,
      });
    },
    [markActivity, scheduleSaveZoom, startCameraAnim]
  );

  const resetHome = useCallback(() => {
    markActivity();
    setHoveredHit(null);
    autoZoomRef.current = true;
    clearZoomStorage();
    const target = activeAirportRef.current;
    const { width, height } = viewportRef.current;
    startCameraAnim({
      kind: 'panTo',
      startLat: cameraRef.current.lat,
      startLon: cameraRef.current.lon,
      startZoom: cameraRef.current.zoom,
      targetLat: target.lat,
      targetLon: target.lon,
      targetZoom: computeDefaultRadarZoom(
        width,
        height,
        target.lat,
        getDefaultRingRadiusNm(activeLayerRef.current)
      ),
      startTime: performance.now(),
      durationMs: HOME_TWEEN_MS,
    });
  }, [markActivity, startCameraAnim]);

  // Hydrate saved traffic altitude filter client-side after mount
  useEffect(() => {
    try {
      if (localStorage.getItem('radarTrafficFilter') === 'all') {
        setTrafficFilter('all');
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  // Initialize tile cache, saved zoom, and ResizeObserver
  useEffect(() => {
    try {
      if (localStorage.getItem('radarZoomDefault') === 'auto') {
        const saved = Number(localStorage.getItem('radarZoom'));
        if (Number.isFinite(saved) && saved > 0) {
          cameraRef.current.zoom = clampRadarZoom(saved);
          autoZoomRef.current = false;
        } else {
          autoZoomRef.current = true;
        }
      } else {
        autoZoomRef.current = true;
        clearZoomStorage();
      }
    } catch {
      // Ignore storage access errors
    }

    const cache = new RadarTileCache({
      onTileUpdate: () => {
        updateStamp();
        scheduleDraw();
      },
    });
    tileCacheRef.current = cache;

    const rb = boxRef.current;
    const syncViewportSize = () => {
      if (!rb) return;
      const rect = rb.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (width > 0 && height > 0) {
        viewportRef.current = { width, height, dpr };
        if (autoZoomRef.current && animStateRef.current?.kind !== 'zoom') {
          const fitted = computeDefaultRadarZoom(
            width,
            height,
            activeAirportRef.current.lat,
            getDefaultRingRadiusNm(activeLayerRef.current)
          );
          cameraRef.current.zoom = fitted;
          if (animStateRef.current?.kind === 'panTo') {
            animStateRef.current.targetZoom = fitted;
          }
        }
        syncTiles(false);
        drawNow();
      }
    };

    syncViewportSize();

    let observer: ResizeObserver | null = null;
    if (rb && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncViewportSize);
      observer.observe(rb);
    }
    window.addEventListener('resize', syncViewportSize);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', syncViewportSize);
      stopCameraAnim();
      if (drawRafRef.current !== null) {
        cancelAnimationFrame(drawRafRef.current);
        drawRafRef.current = null;
      }
      if (saveZoomTimerRef.current) {
        clearTimeout(saveZoomTimerRef.current);
        saveZoomTimerRef.current = null;
      }
      if (syncTimerRef.current) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      lastSyncSigRef.current = null;
      cache.destroy();
      tileCacheRef.current = null;
    };
  }, [drawNow, scheduleDraw, stopCameraAnim, syncTiles, updateStamp]);

  // Reset radar frame index when radar timestamp or AWC mode changes
  useEffect(() => {
    if (awcMode) {
      lastSyncSigRef.current = null;
      return;
    }
    frameIndexRef.current = 0;
  }, [awcMode, radarIsValid, radarStamp]);

  // Sync tiles & draw immediately when radar, traffic, active layer, airport, or expand state changes
  useEffect(() => {
    if (awcMode) return;
    updateStamp();
    syncTiles(false);
    scheduleDraw();
  }, [
    awcMode,
    radarIsValid,
    radarStamp,
    metarFetched,
    activeAirport,
    effectiveLayer,
    traffic,
    trafficFilter,
    expanded,
    paused,
    airports,
    scheduleDraw,
    syncTiles,
    updateStamp,
  ]);

  // Re-center and auto-fit when activeAirport changes; force radar layer when traffic unsupported
  useEffect(() => {
    const prevId = prevAirportIdRef.current;
    if (prevId === activeAirport.id) return;
    prevAirportIdRef.current = activeAirport.id;

    markActivity();
    clearHoveredHit();
    setSelectedTfr(null);
    setSelectedSigmet(null);

    if (!activeAirport.supportsTraffic) {
      setPrefetchTraffic(false);
      setActiveLayer('radar');
    }

    const nextLayer: MapLayerMode = activeAirport.supportsTraffic ? activeLayerRef.current : 'radar';
    autoZoomRef.current = true;
    const { width, height } = viewportRef.current;
    const targetZoom = computeDefaultRadarZoom(
      width,
      height,
      activeAirport.lat,
      getDefaultRingRadiusNm(nextLayer)
    );
    const cam = cameraRef.current;
    const jumpDistNm = distanceNm(cam.lat, cam.lon, activeAirport.lat, activeAirport.lon);

    if (jumpDistNm > 500 || awcModeRef.current) {
      stopCameraAnim();
      cameraRef.current = { lat: activeAirport.lat, lon: activeAirport.lon, zoom: targetZoom };
      updateStamp();
      syncTiles(false);
      scheduleDraw();
    } else {
      startCameraAnim({
        kind: 'panTo',
        startLat: cam.lat,
        startLon: cam.lon,
        startZoom: cam.zoom,
        targetLat: activeAirport.lat,
        targetLon: activeAirport.lon,
        targetZoom,
        startTime: performance.now(),
        durationMs: HOME_TWEEN_MS,
      });
    }
  }, [
    activeAirport,
    clearHoveredHit,
    markActivity,
    scheduleDraw,
    startCameraAnim,
    stopCameraAnim,
    syncTiles,
    updateStamp,
  ]);

  // Clear aircraft tooltip when switching back to radar layer
  useEffect(() => {
    if (effectiveLayer !== 'traffic') {
      setHoveredHit((prev) => (prev?.kind === 'aircraft' ? null : prev));
    }
  }, [effectiveLayer]);

  // Adjust auto-fit zoom between 100 NM (radar) and 25 NM (traffic) on layer switch
  useEffect(() => {
    if (awcMode) return;
    const prev = prevLayerRef.current;
    prevLayerRef.current = effectiveLayer;
    if (prev === effectiveLayer || !autoZoomRef.current) return;

    const { width, height } = viewportRef.current;
    if (width <= 0 || height <= 0) return;

    const targetZoom = computeDefaultRadarZoom(
      width,
      height,
      activeAirportRef.current.lat,
      getDefaultRingRadiusNm(effectiveLayer)
    );
    if (Math.abs(targetZoom - cameraRef.current.zoom) < 1e-4) return;

    startCameraAnim({
      kind: 'zoom',
      startLat: cameraRef.current.lat,
      startLon: cameraRef.current.lon,
      startZoom: cameraRef.current.zoom,
      targetZoom,
      anchorX: width / 2,
      anchorY: height / 2,
      startTime: performance.now(),
      durationMs: HOME_TWEEN_MS,
    });
  }, [effectiveLayer, awcMode, startCameraAnim]);

  // Reset phase timer when waking from sleep or leaving AWC mode
  useEffect(() => {
    if (!awcMode && !sleepActive && trafficSupported) {
      phaseStartMsRef.current = Date.now();
      setPhaseCountdownSec(RADAR_TRAFFIC_CYCLE_MS / 1000);
      setPrefetchTraffic(false);
    }
  }, [awcMode, sleepActive, trafficSupported]);

  // Alternate 30s radar / 30s traffic cycle (only when traffic is supported for activeAirport)
  useEffect(() => {
    if (!autoCycle || awcMode || sleepActive || !trafficSupported) {
      setPrefetchTraffic(false);
      return;
    }

    const tick = () => {
      const now = Date.now();
      const elapsed = now - phaseStartMsRef.current;
      if (elapsed >= RADAR_TRAFFIC_CYCLE_MS) {
        if (pointersRef.current.size === 0) {
          phaseStartMsRef.current = now;
          setPrefetchTraffic(false);
          setPhaseCountdownSec(RADAR_TRAFFIC_CYCLE_MS / 1000);
          setActiveLayer((prev) => (prev === 'radar' ? 'traffic' : 'radar'));
        }
        return;
      }

      const remainingMs = RADAR_TRAFFIC_CYCLE_MS - elapsed;
      setPhaseCountdownSec(Math.max(1, Math.ceil(remainingMs / 1000)));
      setPrefetchTraffic(
        activeLayerRef.current === 'radar' && remainingMs <= TRAFFIC_PREFETCH_MS
      );
    };

    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [autoCycle, awcMode, sleepActive, trafficSupported]);

  // 700 ms animation loop
  useEffect(() => {
    const id = setInterval(() => {
      if (awcModeRef.current) return;
      const frames = radarFramesRef.current;
      if (
        activeLayerRef.current === 'radar' &&
        !pausedRef.current &&
        pointersRef.current.size === 0 &&
        frames.length > 0
      ) {
        frameIndexRef.current = (frameIndexRef.current + 1) % frames.length;
      }
      updateStamp();
      syncTiles();
      scheduleDraw();
    }, 700);

    return () => clearInterval(id);
  }, [scheduleDraw, syncTiles, updateStamp]);

  // Wheel zoom anchored at cursor (non-passive so scrolling stays inside the radar panel)
  useEffect(() => {
    const rb = boxRef.current;
    if (!rb) return;

    const onWheel = (e: WheelEvent) => {
      if (awcModeRef.current) return;
      e.preventDefault();
      markActivity();
      stopCameraAnim();
      setHoveredHit(null);

      const rect = rb.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const deltaPx =
        e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
      const zoomStep = Math.max(-0.5, Math.min(0.5, -deltaPx * 0.0025));
      if (Math.abs(zoomStep) < 1e-4) return;

      const cam = cameraRef.current;
      const next = zoomAroundPoint(
        cam.lat,
        cam.lon,
        cam.zoom,
        cam.zoom + zoomStep,
        e.clientX - rect.left,
        e.clientY - rect.top,
        rect.width,
        rect.height
      );
      cameraRef.current = next;
      autoZoomRef.current = false;
      scheduleSyncTiles();
      scheduleDraw();
      scheduleSaveZoom(next.zoom);
    };

    rb.addEventListener('wheel', onWheel, { passive: false });
    return () => rb.removeEventListener('wheel', onWheel);
  }, [markActivity, scheduleDraw, scheduleSaveZoom, scheduleSyncTiles, stopCameraAnim]);

  // Global activity tracking & 5-minute idle reset
  useEffect(() => {
    const onActivity = () => {
      lastActivityRef.current = Date.now();
    };
    const onGlobalPointerDown = (e: PointerEvent) => {
      lastActivityRef.current = Date.now();
      if (pinnedHitRef.current && boxRef.current && !boxRef.current.contains(e.target as Node)) {
        clearHoveredHit();
      }
    };
    const onBlur = () => {
      setTimeout(() => {
        if (awcModeRef.current && document.activeElement?.tagName === 'IFRAME') {
          lastActivityRef.current = Date.now();
        }
      }, 0);
    };

    document.addEventListener('pointermove', onActivity);
    document.addEventListener('pointerdown', onGlobalPointerDown);
    document.addEventListener('wheel', onActivity, { passive: true });
    document.addEventListener('keydown', onActivity);
    window.addEventListener('blur', onBlur);

    const idleTimer = setInterval(() => {
      const now = Date.now();
      if (now - lastActivityRef.current >= IDLE_RESET_TIMEOUT_MS) {
        lastActivityRef.current = now;
        stopCameraAnim();
        setAwcMode(false);
        setPaused(false);
        setAutoCycle(true);
        setActiveLayer('radar');
        setPrefetchTraffic(false);
        phaseStartMsRef.current = now;
        setPhaseCountdownSec(RADAR_TRAFFIC_CYCLE_MS / 1000);
        setTrafficFilter('low');
        saveTrafficFilter('low');
        setHoveredHit(null);
        autoZoomRef.current = true;
        clearZoomStorage();
        prevAirportIdRef.current = HOME_AIRPORT.id;
        activeAirportRef.current = HOME_AIRPORT;
        hideStationIdsRef.current = undefined;
        trafficSupportedRef.current = Boolean(HOME_AIRPORT.supportsTraffic);
        onIdleResetRef.current?.();
        const { width, height } = viewportRef.current;
        cameraRef.current = {
          lat: HOME_AIRPORT.lat,
          lon: HOME_AIRPORT.lon,
          zoom: computeDefaultRadarZoom(
            width,
            height,
            HOME_AIRPORT.lat,
            getDefaultRingRadiusNm('radar')
          ),
        };
        onCollapseRef.current();
        updateStamp();
        syncTiles(false);
        scheduleDraw();
      }
    }, 1000);

    return () => {
      document.removeEventListener('pointermove', onActivity);
      document.removeEventListener('pointerdown', onGlobalPointerDown);
      document.removeEventListener('wheel', onActivity);
      document.removeEventListener('keydown', onActivity);
      window.removeEventListener('blur', onBlur);
      clearInterval(idleTimer);
    };
  }, [clearHoveredHit, scheduleDraw, stopCameraAnim, syncTiles, updateStamp]);

  // Clamp tooltip inside #radarbox bounds (and re-clamp if async photo resizes it)
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!tip || !hoveredHit) return;
    const clamp = () => {
      const { boxX, boxY, rect } = hoveredHit;
      const tipW = tip.offsetWidth;
      const tipH = tip.offsetHeight;
      const margin = 8;
      const left =
        boxX + 14 + tipW <= rect.width - margin ? boxX + 14 : Math.max(margin, boxX - tipW - 14);
      const top =
        boxY - tipH - 10 >= margin
          ? boxY - tipH - 10
          : Math.min(rect.height - tipH - margin, boxY + 14);
      tip.style.left = `${Math.round(left)}px`;
      tip.style.top = `${Math.round(Math.max(margin, top))}px`;
    };
    clamp();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(clamp);
    ro.observe(tip);
    return () => ro.disconnect();
  }, [hoveredHit]);

  const findHitAtPoint = (rb: HTMLDivElement, clientX: number, clientY: number): HoveredRadarHit | null => {
    const cam = cameraRef.current;
    return findHoveredTarget(
      rb,
      clientX,
      clientY,
      cam.zoom,
      cam.lat,
      cam.lon,
      dataRef.current,
      nowMsRef.current,
      {
        enabled: trafficSupportedRef.current && activeLayerRef.current === 'traffic',
        snapshot: trafficRef.current,
        filterMode: trafficFilterRef.current,
        nowMs: Date.now(),
      },
      {
        activeAirport: activeAirportRef.current,
        hideStationIds: hideStationIdsRef.current,
        airports: airportsRef.current,
      }
    );
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const rb = boxRef.current;
    if (!rb || awcMode) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    markActivity();
    stopCameraAnim();
    clearHoveredHit();

    const rect = rb.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    pointersRef.current.set(e.pointerId, { x, y });
    velocitySamplesRef.current = [{ t: performance.now(), x, y }];
    dragDistanceRef.current = 0;
    wasDraggedRef.current = false;

    rb.style.cursor = 'grabbing';
    rb.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rb = boxRef.current;
    if (!rb || awcMode) return;

    if (pointersRef.current.has(e.pointerId)) {
      markActivity();
      clearHoveredHit();

      const rect = rb.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      if (pointersRef.current.size === 1) {
        const prev = pointersRef.current.get(e.pointerId)!;
        const dx = x - prev.x;
        const dy = y - prev.y;
        dragDistanceRef.current += Math.hypot(dx, dy);
        const dragThreshold = e.pointerType === 'mouse' ? 4 : 10;
        if (dragDistanceRef.current >= dragThreshold) wasDraggedRef.current = true;
        pointersRef.current.set(e.pointerId, { x, y });

        const cam = cameraRef.current;
        const next = panCenterByDelta(cam.lat, cam.lon, cam.zoom, dx, dy);
        cameraRef.current = { ...cam, lat: next.lat, lon: next.lon };

        const now = performance.now();
        const samples = velocitySamplesRef.current;
        samples.push({ t: now, x, y });
        while (samples.length > 2 && now - samples[0].t > 90) {
          samples.shift();
        }

        scheduleSyncTiles();
        scheduleDraw();
      } else if (pointersRef.current.size === 2) {
        const entries = Array.from(pointersRef.current.entries());
        const [idA, ptA] = entries[0];
        const [, ptB] = entries[1];
        const prevMidX = (ptA.x + ptB.x) / 2;
        const prevMidY = (ptA.y + ptB.y) / 2;
        const prevDist = Math.hypot(ptA.x - ptB.x, ptA.y - ptB.y);

        pointersRef.current.set(e.pointerId, { x, y });
        const nextA = idA === e.pointerId ? { x, y } : ptA;
        const nextB = idA === e.pointerId ? ptB : { x, y };
        const nextMidX = (nextA.x + nextB.x) / 2;
        const nextMidY = (nextA.y + nextB.y) / 2;
        const nextDist = Math.hypot(nextA.x - nextB.x, nextA.y - nextB.y);

        let cam = cameraRef.current;
        const panned = panCenterByDelta(
          cam.lat,
          cam.lon,
          cam.zoom,
          nextMidX - prevMidX,
          nextMidY - prevMidY
        );
        cam = { ...cam, lat: panned.lat, lon: panned.lon };

        if (prevDist > 8 && nextDist > 8 && rect.width > 0 && rect.height > 0) {
          const zoomDelta = Math.log2(nextDist / prevDist);
          cam = zoomAroundPoint(
            cam.lat,
            cam.lon,
            cam.zoom,
            cam.zoom + zoomDelta,
            nextMidX,
            nextMidY,
            rect.width,
            rect.height
          );
          autoZoomRef.current = false;
        }

        cameraRef.current = cam;
        wasDraggedRef.current = true;
        scheduleSyncTiles();
        scheduleDraw();
      }
      return;
    }

    const hit = findHitAtPoint(rb, e.clientX, e.clientY);
    rb.style.cursor = hit ? 'pointer' : '';
    updateHoveredHit(hit);
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const rb = boxRef.current;
    if (!rb) return;
    if (rb.hasPointerCapture?.(e.pointerId)) {
      rb.releasePointerCapture(e.pointerId);
    }

    if (!pointersRef.current.has(e.pointerId)) return;
    const wasSingle = pointersRef.current.size === 1;
    pointersRef.current.delete(e.pointerId);

    if (pointersRef.current.size === 0) {
      rb.style.cursor = '';
      if (!autoZoomRef.current) {
        saveZoomStorage(cameraRef.current.zoom);
      }

      if (!cancelled && wasSingle && wasDraggedRef.current) {
        const samples = velocitySamplesRef.current;
        const now = performance.now();
        let startedInertia = false;
        if (samples.length >= 2 && now - samples[samples.length - 1].t < 60) {
          const first = samples[0];
          const last = samples[samples.length - 1];
          const dt = last.t - first.t;
          if (dt > 8) {
            const vx = (last.x - first.x) / dt;
            const vy = (last.y - first.y) / dt;
            if (Math.hypot(vx, vy) > 0.08) {
              startedInertia = true;
              startCameraAnim({ kind: 'inertia', vx, vy, lastTime: now });
            }
          }
        }
        if (!startedInertia) {
          if (syncTimerRef.current) {
            clearTimeout(syncTimerRef.current);
            syncTimerRef.current = null;
          }
          syncTiles();
        }
      } else if (!cancelled && !wasDraggedRef.current) {
        const hit = findHitAtPoint(rb, e.clientX, e.clientY);
        if (hit?.kind === 'tfr') {
          pinnedHitRef.current = false;
          updateHoveredHit(null);
          setSelectedSigmet(null);
          setSelectedTfr(hit.tfr);
        } else if (hit?.kind === 'sigmet') {
          pinnedHitRef.current = false;
          updateHoveredHit(null);
          setSelectedTfr(null);
          setSelectedSigmet(hit.sigmet);
        } else if (hit?.kind === 'station' && onSelectAirportRef.current) {
          pinnedHitRef.current = false;
          updateHoveredHit(null);
          const s = hit.s;
          const hitId = s.id.trim().toUpperCase();
          const hitIcao = s.m?.icaoId?.trim().toUpperCase() || '';
          const matched = airportsRef.current.find(
            (a) =>
              a.id.toUpperCase() === hitId ||
              (hitIcao && a.icaoId?.toUpperCase() === hitIcao) ||
              (a.faaId?.toUpperCase() === hitId)
          );
          const fallback: AirportEntry | null =
            !matched && s.m && typeof s.m.lat === 'number' && typeof s.m.lon === 'number'
              ? {
                  id: hitIcao || hitId,
                  ...(hitIcao ? { icaoId: hitIcao } : {}),
                  name: s.m.name?.trim() || hitIcao || hitId,
                  lat: s.m.lat,
                  lon: s.m.lon,
                  hasMetar: true,
                  ...(typeof s.m.priority === 'number' ? { priority: s.m.priority } : {}),
                }
              : null;
          const target = matched ?? fallback;
          if (target && target.id.toUpperCase() !== activeAirportRef.current.id.toUpperCase()) {
            onSelectAirportRef.current(target);
          }
        } else {
          pinnedHitRef.current = e.pointerType !== 'mouse' && Boolean(hit);
          rb.style.cursor = hit ? 'pointer' : '';
          updateHoveredHit(hit);
        }
      }

      velocitySamplesRef.current = [];
    } else if (pointersRef.current.size === 1) {
      velocitySamplesRef.current = [];
    }
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointersRef.current.size > 0) return;
    if (e.pointerType !== 'mouse' || pinnedHitRef.current) return;
    if (boxRef.current) boxRef.current.style.cursor = '';
    clearHoveredHit();
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rb = boxRef.current;
    if (!rb || awcMode || wasDraggedRef.current) return;
    const rect = rb.getBoundingClientRect();
    zoomBy(1, e.clientX - rect.left, e.clientY - rect.top);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (awcMode || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = 90;
    let dx = 0;
    let dy = 0;
    if (e.key === 'ArrowLeft') dx = step;
    else if (e.key === 'ArrowRight') dx = -step;
    else if (e.key === 'ArrowUp') dy = step;
    else if (e.key === 'ArrowDown') dy = -step;
    else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomBy(1);
      return;
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomBy(-1);
      return;
    } else if (e.key === '0' || e.key === 'Home') {
      e.preventDefault();
      resetHome();
      return;
    } else {
      return;
    }

    e.preventDefault();
    markActivity();
    stopCameraAnim();
    clearHoveredHit();
    const cam = cameraRef.current;
    const target = panCenterByDelta(cam.lat, cam.lon, cam.zoom, dx, dy);
    startCameraAnim({
      kind: 'panTo',
      startLat: cam.lat,
      startLon: cam.lon,
      startZoom: cam.zoom,
      targetLat: target.lat,
      targetLon: target.lon,
      targetZoom: cam.zoom,
      startTime: performance.now(),
      durationMs: 140,
    });
  };

  const isTrafficView = !awcMode && effectiveLayer === 'traffic';

  const visibleTrafficCount = useMemo(() => {
    if (!traffic || !traffic.aircraft.length || traffic.fetchedMs <= 0) return 0;
    if (Date.now() - traffic.fetchedMs > ADSB_STALE_MS) return 0;
    return filterTrafficAircraft(traffic.aircraft, trafficFilter, cameraRef.current.zoom).length;
  }, [traffic, trafficFilter]);

  const activeSigmetCount = useMemo(() => getActiveSigmets(data, nowMs).length, [data, nowMs]);
  const activeTfrCount = useMemo(() => getActiveTfrs(data, nowMs).length, [data, nowMs]);

  const trafficSourceLabel = traffic?.source || 'adsb.fi';
  const trafficOffline = Boolean(isTrafficView && traffic?.error && !traffic.aircraft.length);
  const trafficRetrying = Boolean(isTrafficView && traffic?.error && traffic.aircraft.length > 0);
  const autoLabel = autoCycle ? `Auto ${String(phaseCountdownSec).padStart(2, '0')}s` : 'Auto';

  return (
    <section className="radarpanel">
      <div className="radarhead">
        <h2>{isTrafficView ? 'Regional traffic' : 'Regional radar'}</h2>
        <div className="segctrl">
          <button
            type="button"
            className={awcMode ? 'active' : undefined}
            title={awcMode ? 'Return to local radar and traffic' : 'Switch to NOAA Aviation Weather map'}
            onClick={() => {
              markActivity();
              setHoveredHit(null);
              setAwcMode((v) => !v);
            }}
          >
            {awcMode ? 'Local Radar' : 'NOAA Weather'}
          </button>
          <a
            target="_blank"
            rel="noopener noreferrer"
            href={awcUrl}
            title="Open NOAA Aviation Weather in new window"
            aria-label="Open NOAA Aviation Weather in new window"
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M6.5 3.5H3.5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-3" />
              <path d="M9.5 2.5h4v4" />
              <path d="M13.5 2.5 7.5 8.5" />
            </svg>
          </a>
        </div>
      </div>

      <div className="radartools">
        {!awcMode && (
          <>
            {trafficSupported && (
              <div className="segctrl">
                <button
                  type="button"
                  className={autoCycle ? 'active' : undefined}
                  title="Alternate 30s weather radar and 30s ADS-B traffic"
                  onClick={() => {
                    markActivity();
                    const next = !autoCycle;
                    setAutoCycle(next);
                    if (next) {
                      phaseStartMsRef.current = Date.now();
                      setPhaseCountdownSec(RADAR_TRAFFIC_CYCLE_MS / 1000);
                      setPrefetchTraffic(false);
                    }
                  }}
                >
                  {autoLabel}
                </button>
                <button
                  type="button"
                  className={effectiveLayer === 'radar' ? 'active' : undefined}
                  title="Show regional weather radar"
                  onClick={() => {
                    markActivity();
                    setAutoCycle(false);
                    setPrefetchTraffic(false);
                    setActiveLayer('radar');
                  }}
                >
                  Radar
                </button>
                <button
                  type="button"
                  className={effectiveLayer === 'traffic' ? 'active' : undefined}
                  title="Show live ADS-B traffic"
                  onClick={() => {
                    markActivity();
                    setAutoCycle(false);
                    setActiveLayer('traffic');
                  }}
                >
                  Traffic
                </button>
              </div>
            )}
            {effectiveLayer === 'radar' ? (
              <button
                type="button"
                className="toolpill"
                onClick={() => {
                  markActivity();
                  setPaused((p) => !p);
                }}
              >
                {paused ? 'Play' : 'Pause'}
              </button>
            ) : (
              <button
                type="button"
                className="toolpill"
                title="Cycle traffic altitude filter (<= 12,000 ft MSL vs all altitudes)"
                onClick={() => {
                  markActivity();
                  setTrafficFilter((prev) => {
                    const next = prev === 'low' ? 'all' : 'low';
                    saveTrafficFilter(next);
                    return next;
                  });
                }}
              >
                {trafficFilter === 'low' ? "≤ 12k'" : 'All Alt'}
              </button>
            )}
          </>
        )}
        <div className="segctrl toolright">
          {!awcMode && (
            <button type="button" onClick={resetHome}>
              Reset
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              markActivity();
              onToggleExpand();
            }}
          >
            {expanded ? 'Back' : 'Expand'}
          </button>
        </div>
      </div>

      <div
        id="radarbox"
        ref={boxRef}
        tabIndex={awcMode ? -1 : 0}
        aria-label="Interactive regional weather radar"
        className={awcMode ? 'awc' : undefined}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handlePointerDown}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
      >
        <canvas ref={canvasRef} width={384} height={284} />
        {awcMode && <iframe src={awcUrl} title="Aviation Weather Center GFA" />}
        {!awcMode && (
          <>
            <div id="radarstamp" className="radarhud">
              {stampText}
            </div>
            <div
              className="radarzoom"
              onPointerDown={(e) => e.stopPropagation()}
              onPointerMove={(e) => {
                e.stopPropagation();
                clearHoveredHit();
                if (boxRef.current) boxRef.current.style.cursor = '';
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <button type="button" title="Zoom in" aria-label="Zoom in" onClick={() => zoomBy(1)}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M3.5 8h9" />
                  <path d="M8 3.5v9" />
                </svg>
              </button>
              <button type="button" title="Zoom out" aria-label="Zoom out" onClick={() => zoomBy(-1)}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M3.5 8h9" />
                </svg>
              </button>
            </div>
          </>
        )}
        <div className="radartip" ref={tipRef} hidden={!hoveredHit || awcMode}>
          {hoveredHit &&
            (hoveredHit.kind === 'station' ? (
              <StationTooltipContent hit={hoveredHit} />
            ) : hoveredHit.kind === 'aircraft' ? (
              <AircraftTooltipContent ac={hoveredHit.ac} />
            ) : hoveredHit.kind === 'tfr' ? (
              <TfrTooltipContent tfr={hoveredHit.tfr} />
            ) : (
              <SigmetTooltipContent sigmet={hoveredHit.sigmet} />
            ))}
        </div>
      </div>

      <div className="radarfoot">
        {!awcMode && (
          <div className="legend">
            <span style={{ color: '#00c853' }}>● VFR</span>
            <span style={{ color: '#2979ff' }}>● MVFR</span>
            <span style={{ color: '#ff4545' }}>● IFR</span>
            <span style={{ color: '#e040fb' }}>● LIFR</span>
            <span>● Unknown</span>
            <span style={{ color: '#ffffff' }}>━ Wind</span>
            <span style={{ color: '#ff4545' }}>━ Gust</span>
            {activeSigmetCount > 0 && <span style={{ color: '#a81818' }}>━ SIGMET</span>}
            {activeTfrCount > 0 && <span style={{ color: '#ff8a3d' }}>━ TFR</span>}
            {isTrafficView && (
              <span style={{ color: trafficOffline ? '#ffd18a' : '#5ee3ff' }}>
                {trafficOffline ? '✈ Traffic offline' : `✈ ${visibleTrafficCount} Traffic`}
              </span>
            )}
          </div>
        )}
        <small>
          {awcMode
            ? 'NOAA Aviation Weather Center · native map'
            : isTrafficView
              ? `${trafficSourceLabel} · ${RADAR_RANGE_RINGS_NM.join('/')} NM rings${trafficRetrying ? ' · Retrying' : ''}`
              : `IEM NEXRAD · ${RADAR_RANGE_RINGS_NM.join('/')} NM rings`}
        </small>
      </div>

      {selectedTfr && (
        <TfrDetailModal
          tfr={selectedTfr}
          sleepActive={sleepActive}
          onClose={() => setSelectedTfr(null)}
        />
      )}

      {selectedSigmet && (
        <SigmetDetailModal
          sigmet={selectedSigmet}
          sleepActive={sleepActive}
          onClose={() => setSelectedSigmet(null)}
        />
      )}
    </section>
  );
}

function AircraftTooltipContent({ ac }: { ac: TrafficAircraft }) {
  const gsText = ac.gsKt !== null ? `${Math.round(ac.gsKt)} kt` : '—';
  const trackText = ac.trackDeg !== null ? `${String(Math.round(ac.trackDeg)).padStart(3, '0')}°` : '—';
  const vertText = formatVerticalRate(ac.vertRateFpm);
  const ageSec = Math.round(ac.seenPosSec);
  const description = ac.description || lookupAircraftDescription(ac.typeCode);
  const photo = useAircraftPhoto(ac.hex, ac.typeCode);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [photo?.src]);

  return (
    <>
      <div className="tiphead">
        <b>{ac.callsign}</b>
        {ac.registration && ac.registration !== ac.callsign && (
          <span className="tipmeta">{ac.registration}</span>
        )}
        {ac.typeCode && <span className="typebadge">{ac.typeCode}</span>}
        <span className="tipage">{ageSec <= 1 ? 'live' : `${ageSec}s ago`}</span>
      </div>
      <div className="tipaircraft">
        <div>
          {formatAircraftAltitudeFull(ac)}
          {vertText !== '—' ? ` · ${vertText}` : ''}
        </div>
        <div>
          GS {gsText} · Track {trackText}
          {ac.squawk ? ` · Sqwk ${ac.squawk}` : ''}
        </div>
        {description && <div className="tipmeta">{description}</div>}
      </div>
      {photo && !imgFailed && (
        <div className="tipphoto">
          <img
            src={photo.src}
            alt={ac.registration || ac.callsign}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
          />
          {photo.photographer && (
            <span className="tipphoto-credit">
              {photo.isGeneric ? photo.photographer : `© ${photo.photographer}`}
            </span>
          )}
        </div>
      )}
    </>
  );
}

function StationTooltipContent({ hit }: { hit: Extract<HoveredRadarHit, { kind: 'station' }> }) {
  const { s } = hit;
  const m = s.m;
  const noMetarName = NO_METAR_AIRPORT_NAMES[s.id];
  if (noMetarName && !m) {
    return (
      <>
        <div className="tiphead">
          <b>{s.id}</b>
        </div>
        <div className="tipmeta">{noMetarName} • No on-field METAR</div>
      </>
    );
  }
  if (!m && !s.hasMetar) {
    return (
      <>
        <div className="tiphead">
          <b>{s.id}</b>
        </div>
        <div className="tipmeta">
          {s.name ? `${s.name} • ` : ''}Public airport · No METAR
        </div>
      </>
    );
  }
  if (!m) {
    return (
      <>
        <div className="tiphead">
          <b>{s.id}</b>
        </div>
        <div className="tipmeta">
          {s.name ? `${s.name} • ` : ''}Current METAR unavailable
        </div>
      </>
    );
  }

  const age = Math.max(0, Math.round((Date.now() / 1000 - m.obsTime) / 60));
  return (
    <>
      <div className="tiphead">
        <b>{s.id}</b>
        {s.cat !== 'Unknown' && (
          <span className={`flightbadge ${s.cat.toLowerCase()}`}>{s.cat}</span>
        )}
        <span className="tipage">{age} min old</span>
      </div>
      {m.name && <div className="tipmeta">{m.name}</div>}
      <FormattedReport
        text={typeof m.rawOb === 'string' ? m.rawOb.trim() : ''}
        fallback="METAR details unavailable"
        className="tipmetar"
      />
    </>
  );
}

function SigmetTooltipContent({ sigmet }: { sigmet: ActiveSigmet }) {
  const fromText =
    sigmet.validFromSec !== undefined
      ? `${localTime(sigmet.validFromSec * 1000)} ${tzAbbr(sigmet.validFromSec * 1000)}`
      : null;
  const toText =
    sigmet.validToSec !== undefined
      ? `${localTime(sigmet.validToSec * 1000)} ${tzAbbr(sigmet.validToSec * 1000)}`
      : null;

  return (
    <>
      <div className="tiphead">
        <b>{sigmet.seriesId ? `SIGMET ${sigmet.seriesId}` : 'SIGMET'}</b>
        <span className="typebadge">{sigmet.label}</span>
      </div>
      <div className="tipaircraft">
        {sigmet.level && <div>{sigmet.level}</div>}
        {sigmet.movement && <div>Moving {sigmet.movement.toLowerCase()}</div>}
        {(fromText || toText) && (
          <div className="tipmeta">
            Valid {fromText ?? '—'} – {toText ?? '—'}
          </div>
        )}
        <div className="tipmeta sigmet-click-hint">Click for full text</div>
      </div>
    </>
  );
}

interface SigmetDetailModalProps {
  sigmet: ActiveSigmet;
  sleepActive: boolean;
  onClose: () => void;
}

function SigmetDetailModal({ sigmet, sleepActive, onClose }: SigmetDetailModalProps) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const fromText =
    sigmet.validFromSec !== undefined
      ? `${localTime(sigmet.validFromSec * 1000)} ${tzAbbr(sigmet.validFromSec * 1000)}`
      : null;
  const toText =
    sigmet.validToSec !== undefined
      ? `${localTime(sigmet.validToSec * 1000)} ${tzAbbr(sigmet.validToSec * 1000)}`
      : null;

  useEffect(() => {
    if (sleepActive) onCloseRef.current();
  }, [sleepActive]);

  useEffect(() => {
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        onCloseRef.current();
      }, TFR_MODAL_IDLE_TIMEOUT_MS);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      resetIdle();
    };

    resetIdle();
    window.addEventListener('pointermove', resetIdle, { passive: true });
    window.addEventListener('pointerdown', resetIdle, { passive: true });
    window.addEventListener('wheel', resetIdle, { passive: true });
    window.addEventListener('keydown', onKeyDown);

    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      window.removeEventListener('pointermove', resetIdle);
      window.removeEventListener('pointerdown', resetIdle);
      window.removeEventListener('wheel', resetIdle);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <div
      className="tfr-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sigmet-modal-title"
      onClick={onClose}
    >
      <div
        className={`tfr-modal ${sigmet.isConvective ? 'sigmet-modal-conv' : 'sigmet-modal'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tfr-modal-head">
          <div className="tfr-modal-title-row">
            <h3 id="sigmet-modal-title">
              {sigmet.seriesId ? `SIGMET ${sigmet.seriesId}` : 'SIGMET'}
            </h3>
            <span className="typebadge">{sigmet.label}</span>
          </div>
          <button
            type="button"
            className="tfr-modal-close"
            aria-label="Close SIGMET details"
            title="Close"
            onClick={onClose}
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M4 4l8 8" />
              <path d="M12 4l-8 8" />
            </svg>
          </button>
        </div>

        {(sigmet.level || sigmet.movement || fromText || toText || sigmet.office) && (
          <div className="tfr-modal-meta">
            <div className="tfr-modal-details">
              {sigmet.level && <span>{sigmet.level}</span>}
              {sigmet.movement && <span>Movement: {sigmet.movement}</span>}
              {(fromText || toText) && (
                <span>
                  Valid: {fromText ?? '—'} – {toText ?? '—'}
                </span>
              )}
              {sigmet.office && <span>Issued by {sigmet.office}</span>}
            </div>
          </div>
        )}

        <div
          className="tfr-modal-body"
          onScroll={() => {
            window.dispatchEvent(new Event('pointermove'));
          }}
        >
          {sigmet.rawText ? (
            <pre className="tfr-modal-notam">{sigmet.rawText}</pre>
          ) : (
            <div className="tfr-modal-state">Full SIGMET text unavailable.</div>
          )}
        </div>

        <div className="tfr-modal-foot">
          <small>Auto-closes after 2 min of inactivity</small>
          <a
            href="https://aviationweather.gov/gfa/?tab=sigmet"
            target="_blank"
            rel="noopener noreferrer"
          >
            AWC SIGMETs →
          </a>
        </div>
      </div>
    </div>
  );
}

const TFR_MODAL_IDLE_TIMEOUT_MS = 2 * 60 * 1000;
const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '');

function formatTfrDateTime(iso: string | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const datePart = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    month: 'short',
    day: 'numeric',
  }).format(ms);
  return `${datePart} ${localTime(ms / 1000)} ${tzAbbr(ms)}`;
}

function getTfrSummary(tfr: ActiveTfr, nowMs = Date.now()) {
  const altRange =
    tfr.lowerAlt && tfr.upperAlt
      ? `${tfr.lowerAlt} – ${tfr.upperAlt}`
      : tfr.upperAlt
        ? `Up to ${tfr.upperAlt}`
        : tfr.lowerAlt
          ? `From ${tfr.lowerAlt}`
          : null;

  const effMs = tfr.effective ? Date.parse(tfr.effective) : NaN;
  const expMs = tfr.expires ? Date.parse(tfr.expires) : NaN;
  let statusLabel: 'Active' | 'Scheduled' | 'Expired' | null = null;
  if (Number.isFinite(effMs) && Number.isFinite(expMs)) {
    if (nowMs < effMs) statusLabel = 'Scheduled';
    else if (nowMs > expMs) statusLabel = 'Expired';
    else statusLabel = 'Active';
  } else if (Number.isFinite(effMs)) {
    statusLabel = nowMs < effMs ? 'Scheduled' : 'Active';
  }

  const effText = formatTfrDateTime(tfr.effective);
  const expText = formatTfrDateTime(tfr.expires);
  const timeRange =
    effText || expText ? `${effText ?? '—'} – ${expText ?? 'Until further notice'}` : null;

  const displayTitle = tfr.localName || tfr.title;
  const metaParts = [
    tfr.radiusNm ? `${tfr.radiusNm} NM radius` : null,
    tfr.facility ? `ARTCC ${tfr.facility}` : null,
    tfr.state || null,
  ].filter(Boolean);

  return { altRange, statusLabel, timeRange, displayTitle, metaParts };
}

function TfrTooltipContent({ tfr }: { tfr: ActiveTfr }) {
  const { altRange, statusLabel, timeRange, displayTitle, metaParts } = getTfrSummary(tfr);

  return (
    <>
      <div className="tiphead">
        <b>TFR {tfr.notamId}</b>
        {tfr.legal && <span className="typebadge">{tfr.legal}</span>}
        {statusLabel && (
          <span className={`flightbadge tfr-status-${statusLabel.toLowerCase()}`}>
            {statusLabel}
          </span>
        )}
      </div>
      <div className="tipaircraft">
        {displayTitle && <div>{displayTitle}</div>}
        {altRange && <div>Altitude {altRange}</div>}
        {timeRange && <div className="tipmeta">{timeRange}</div>}
        {metaParts.length > 0 && <div className="tipmeta">{metaParts.join(' · ')}</div>}
        <div className="tipmeta tfr-click-hint">Click for full NOTAM</div>
      </div>
    </>
  );
}

interface TfrDetailModalProps {
  tfr: ActiveTfr;
  sleepActive: boolean;
  onClose: () => void;
}

function TfrDetailModal({ tfr, sleepActive, onClose }: TfrDetailModalProps) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const faaUrl = `https://tfr.faa.gov/tfr3/?page=detail_${tfr.notamId.replace('/', '_')}.html`;
  const { altRange, statusLabel, timeRange, displayTitle, metaParts } = getTfrSummary(tfr);

  // Close when screen sleeps
  useEffect(() => {
    if (sleepActive) onCloseRef.current();
  }, [sleepActive]);

  // Auto-close after 2 minutes of inactivity and on Escape
  useEffect(() => {
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        onCloseRef.current();
      }, TFR_MODAL_IDLE_TIMEOUT_MS);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      resetIdle();
    };

    resetIdle();
    window.addEventListener('pointermove', resetIdle, { passive: true });
    window.addEventListener('pointerdown', resetIdle, { passive: true });
    window.addEventListener('wheel', resetIdle, { passive: true });
    window.addEventListener('keydown', onKeyDown);

    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      window.removeEventListener('pointermove', resetIdle);
      window.removeEventListener('pointerdown', resetIdle);
      window.removeEventListener('wheel', resetIdle);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Fetch full NOTAM text on demand via Worker/Nitro proxy
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setText(null);

    const load = async () => {
      try {
        const res = await fetch(
          `${API_BASE}/api/tfr?id=${encodeURIComponent(tfr.notamId)}`,
          { headers: { Accept: 'application/json' }, signal: controller.signal }
        );
        const payload = (await res.json()) as { text?: string; error?: string };
        if (controller.signal.aborted) return;
        if (!res.ok || !payload.text) {
          throw new Error(payload.error || `HTTP ${res.status}`);
        }
        setText(payload.text);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    void load();
    return () => controller.abort();
  }, [tfr.notamId]);

  return (
    <div
      className="tfr-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tfr-modal-title"
      onClick={onClose}
    >
      <div className="tfr-modal" onClick={(e) => e.stopPropagation()}>
        <div className="tfr-modal-head">
          <div className="tfr-modal-title-row">
            <h3 id="tfr-modal-title">TFR {tfr.notamId}</h3>
            {tfr.legal && <span className="typebadge">{tfr.legal}</span>}
            {statusLabel && (
              <span className={`flightbadge tfr-status-${statusLabel.toLowerCase()}`}>
                {statusLabel}
              </span>
            )}
          </div>
          <button
            type="button"
            className="tfr-modal-close"
            aria-label="Close TFR details"
            title="Close"
            onClick={onClose}
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M4 4l8 8" />
              <path d="M12 4l-8 8" />
            </svg>
          </button>
        </div>

        {(displayTitle || altRange || timeRange || metaParts.length > 0) && (
          <div className="tfr-modal-meta">
            {displayTitle && <div className="tfr-modal-subtitle">{displayTitle}</div>}
            <div className="tfr-modal-details">
              {altRange && <span>Altitude: {altRange}</span>}
              {timeRange && <span>Effective: {timeRange}</span>}
              {metaParts.length > 0 && <span>{metaParts.join(' · ')}</span>}
            </div>
          </div>
        )}

        <div
          className="tfr-modal-body"
          onScroll={() => {
            window.dispatchEvent(new Event('pointermove'));
          }}
        >
          {loading ? (
            <div className="tfr-modal-state">Loading full NOTAM text…</div>
          ) : error ? (
            <div className="tfr-modal-state error">
              <div>Unable to load NOTAM text ({error}).</div>
              <a href={faaUrl} target="_blank" rel="noopener noreferrer">
                View on FAA TFR website →
              </a>
            </div>
          ) : (
            <pre className="tfr-modal-notam">{text}</pre>
          )}
        </div>

        <div className="tfr-modal-foot">
          <small>Auto-closes after 2 min of inactivity</small>
          <a href={faaUrl} target="_blank" rel="noopener noreferrer">
            FAA Official Detail →
          </a>
        </div>
      </div>
    </div>
  );
}
