import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AWC_URL, FIELD_LAT, FIELD_LON } from '~/config/station';
import {
  chooseTileZoom,
  clampRadarCenter,
  clampRadarZoom,
  computeDefaultRadarZoom,
  DEFAULT_RADAR_ZOOM,
  findHoveredStation,
  getVisibleTileRange,
  panCenterByDelta,
  zoomAroundPoint,
  type HoveredStationHit,
  type VisibleTileRange,
} from '~/lib/radarMath';
import { drawRadarScene, esriTileUrl, radarTileUrl } from '~/lib/radarRenderer';
import { RadarTileCache, tileKey, wrapTileX, type TileRequest } from '~/lib/radarTileCache';
import { fresh, localTime, tzAbbr } from '~/lib/time';
import type { WeatherCache } from '~/types/weather';

const IDLE_RESET_TIMEOUT_MS = 5 * 60 * 1000;
const RADAR_STALE_MS = 5_400_000;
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
  expanded: boolean;
  onToggleExpand: () => void;
  onCollapse: () => void;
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

export function RadarPanel({ data, nowMs, expanded, onToggleExpand, onCollapse }: RadarPanelProps) {
  const [awcMode, setAwcMode] = useState(false);
  const [paused, setPaused] = useState(false);
  const [stampText, setStampText] = useState('Loading radar…');
  const [hoveredHit, setHoveredHit] = useState<HoveredStationHit | null>(null);

  const boxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);

  const dataRef = useRef(data);
  dataRef.current = data;

  const nowMsRef = useRef(nowMs);
  nowMsRef.current = nowMs;

  const awcModeRef = useRef(awcMode);
  awcModeRef.current = awcMode;

  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const onCollapseRef = useRef(onCollapse);
  onCollapseRef.current = onCollapse;

  const cameraRef = useRef<CameraState>({
    lat: FIELD_LAT,
    lon: FIELD_LON,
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
    setHoveredHit((prev) => (prev === null ? prev : null));
  }, []);

  const updateHoveredHit = useCallback((hit: HoveredStationHit | null) => {
    setHoveredHit((prev) => {
      if (prev === null && hit === null) return prev;
      if (
        prev &&
        hit &&
        prev.s.id === hit.s.id &&
        prev.s.m?.obsTime === hit.s.m?.obsTime &&
        Math.abs(prev.boxX - hit.boxX) < 0.5 &&
        Math.abs(prev.boxY - hit.boxY) < 0.5
      ) {
        return prev;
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
    const idx = pausedRef.current
      ? frames.length - 1
      : ((frameIndexRef.current % frames.length) + frames.length) % frames.length;
    return { frame: frames[idx] ?? null, index: idx };
  }, []);

  const updateStamp = useCallback(() => {
    if (awcModeRef.current) return;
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
      `${localTime(frame.t)} ${tzAbbr(frame.t)} • frame | latest ${localTime(latest)} ${tzAbbr(latest)} • Dark map`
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

      const framesSig = frames.length ? frames[frames.length - 1].key : 'none';
      const modeSig = pausedRef.current ? `paused:${activeFrame?.key ?? 'none'}` : 'play';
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

      for (const [layer, service] of [
        ['base', 'World_Dark_Gray_Base'],
        ['labels', 'World_Dark_Gray_Reference'],
      ] as const) {
        pushGrid(layer, range, 0, (x, y) => esriTileUrl(service, tileZ, x, y));
      }

      if (activeNotStale && activeFrame) {
        pushGrid(activeFrame.layer, range, 1, (x, y) => radarTileUrl(activeFrame.key, tileZ, x, y));

        // Prefetch remaining visible radar timestamps in playback order (skipped while paused)
        if (!pausedRef.current) {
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
    const { width, height } = viewportRef.current;
    startCameraAnim({
      kind: 'panTo',
      startLat: cameraRef.current.lat,
      startLon: cameraRef.current.lon,
      startZoom: cameraRef.current.zoom,
      targetLat: FIELD_LAT,
      targetLon: FIELD_LON,
      targetZoom: computeDefaultRadarZoom(width, height),
      startTime: performance.now(),
      durationMs: HOME_TWEEN_MS,
    });
  }, [markActivity, startCameraAnim]);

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
          const fitted = computeDefaultRadarZoom(width, height);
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

  // Sync tiles & draw immediately when radar timestamp, METAR batch, mode, or expand state changes
  useEffect(() => {
    if (awcMode) {
      lastSyncSigRef.current = null;
      return;
    }
    frameIndexRef.current = 0;
    updateStamp();
    syncTiles(false);
    scheduleDraw();
  }, [awcMode, radarIsValid, radarStamp, metarFetched, expanded, paused, scheduleDraw, syncTiles, updateStamp]);

  // 700 ms animation loop
  useEffect(() => {
    const id = setInterval(() => {
      if (awcModeRef.current) return;
      const frames = radarFramesRef.current;
      if (!pausedRef.current && pointersRef.current.size === 0 && frames.length > 0) {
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
    const onBlur = () => {
      setTimeout(() => {
        if (awcModeRef.current && document.activeElement?.tagName === 'IFRAME') {
          lastActivityRef.current = Date.now();
        }
      }, 0);
    };

    document.addEventListener('pointermove', onActivity);
    document.addEventListener('pointerdown', onActivity);
    document.addEventListener('wheel', onActivity, { passive: true });
    document.addEventListener('keydown', onActivity);
    window.addEventListener('blur', onBlur);

    const idleTimer = setInterval(() => {
      if (Date.now() - lastActivityRef.current >= IDLE_RESET_TIMEOUT_MS) {
        lastActivityRef.current = Date.now();
        stopCameraAnim();
        setAwcMode(false);
        setPaused(false);
        setHoveredHit(null);
        autoZoomRef.current = true;
        clearZoomStorage();
        const { width, height } = viewportRef.current;
        cameraRef.current = {
          lat: FIELD_LAT,
          lon: FIELD_LON,
          zoom: computeDefaultRadarZoom(width, height),
        };
        onCollapseRef.current();
        updateStamp();
        syncTiles(false);
        scheduleDraw();
      }
    }, 1000);

    return () => {
      document.removeEventListener('pointermove', onActivity);
      document.removeEventListener('pointerdown', onActivity);
      document.removeEventListener('wheel', onActivity);
      document.removeEventListener('keydown', onActivity);
      window.removeEventListener('blur', onBlur);
      clearInterval(idleTimer);
    };
  }, [scheduleDraw, stopCameraAnim, syncTiles, updateStamp]);

  // Clamp tooltip inside #radarbox bounds
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!tip || !hoveredHit) return;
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
  }, [hoveredHit]);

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
        if (dragDistanceRef.current >= 4) wasDraggedRef.current = true;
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

    const cam = cameraRef.current;
    const hit = findHoveredStation(
      rb,
      e.clientX,
      e.clientY,
      cam.zoom,
      cam.lat,
      cam.lon,
      dataRef.current,
      nowMsRef.current
    );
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
        const cam = cameraRef.current;
        const hit = findHoveredStation(
          rb,
          e.clientX,
          e.clientY,
          cam.zoom,
          cam.lat,
          cam.lon,
          dataRef.current,
          nowMsRef.current
        );
        rb.style.cursor = hit ? 'pointer' : '';
        updateHoveredHit(hit);
      }

      velocitySamplesRef.current = [];
    } else if (pointersRef.current.size === 1) {
      velocitySamplesRef.current = [];
    }
  };

  const handlePointerLeave = () => {
    if (pointersRef.current.size > 0) return;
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

  return (
    <section className="radarpanel">
      <h2>Regional radar</h2>
      <div className="radartools">
        <button
          type="button"
          onClick={() => {
            markActivity();
            setHoveredHit(null);
            setAwcMode((v) => !v);
          }}
        >
          {awcMode ? 'Local Radar' : 'NOAA Aviation Weather'}
        </button>
        <a target="_blank" rel="noopener noreferrer" href={AWC_URL}>
          Open NOAA
        </a>
        {!awcMode && (
          <>
            <button type="button" onClick={() => zoomBy(-1)}>
              −
            </button>
            <button type="button" onClick={() => zoomBy(1)}>
              +
            </button>
            <button type="button" onClick={resetHome}>
              Home
            </button>
          </>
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
        {!awcMode && (
          <button
            type="button"
            onClick={() => {
              markActivity();
              setPaused((p) => !p);
            }}
          >
            {paused ? 'Play' : 'Pause'}
          </button>
        )}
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
        {awcMode && <iframe src={AWC_URL} title="Aviation Weather Center GFA" />}
        <div className="radartip" ref={tipRef} hidden={!hoveredHit || awcMode}>
          {hoveredHit && <StationTooltipContent hit={hoveredHit} />}
        </div>
      </div>

      <div id="radarstamp" style={awcMode ? { display: 'none' } : undefined}>
        {stampText}
      </div>

      <div className="legend" style={awcMode ? { display: 'none' } : undefined}>
        <span style={{ color: '#00c853' }}>● VFR</span>
        <span style={{ color: '#2979ff' }}>● MVFR</span>
        <span style={{ color: '#ff4545' }}>● IFR</span>
        <span style={{ color: '#e040fb' }}>● LIFR</span>
        <span>● Unknown</span>
        <span style={{ color: '#ffffff' }}>━ Wind</span>
        <span style={{ color: '#ff4545' }}>━ Gust</span>
      </div>
      <small>{awcMode ? 'NOAA Aviation Weather Center · native map' : 'IEM NEXRAD / Esri • 25/50 NM rings'}</small>
    </section>
  );
}

function StationTooltipContent({ hit }: { hit: HoveredStationHit }) {
  const { s } = hit;
  const m = s.m;
  if (s.id === '50R' && !m) {
    return (
      <>
        <div className="tiphead">
          <b>50R</b>
        </div>
        <div className="tipmeta">Lockhart Municipal • No on-field METAR</div>
      </>
    );
  }
  if (!m) {
    return (
      <>
        <div className="tiphead">
          <b>{s.id}</b>
        </div>
        <div className="tipmeta">Current METAR unavailable</div>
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
      <pre className="tipmetar">{m.rawOb || 'METAR details unavailable'}</pre>
    </>
  );
}
