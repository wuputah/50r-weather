import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AWC_URL, FIELD_LAT, FIELD_LON, RADAR_AIRPORTS } from '~/config/station';
import {
  drawWindBarb,
  findHoveredStation,
  projectMap,
  stationLabelPos,
  type HoveredStationHit,
} from '~/lib/radarMath';
import { fresh, localTime, tzAbbr } from '~/lib/time';
import type { WeatherCache } from '~/types/weather';

const IDLE_RESET_TIMEOUT_MS = 5 * 60 * 1000;
const RADAR_OPACITY = 0.5;
const DEFAULT_ZOOM = 8;
const MIN_ZOOM = 6;
const MAX_ZOOM = 12;

interface RadarFrame {
  c: HTMLCanvasElement;
  t: Date;
}

interface RadarPanelProps {
  data: WeatherCache;
  nowMs: number;
  expanded: boolean;
  onToggleExpand: () => void;
  onCollapse: () => void;
}

function clampZoom(z: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
}

export function RadarPanel({ data, nowMs, expanded, onToggleExpand, onCollapse }: RadarPanelProps) {
  const [awcMode, setAwcMode] = useState(false);
  const [paused, setPaused] = useState(false);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [centerLat, setCenterLat] = useState(FIELD_LAT);
  const [centerLon, setCenterLon] = useState(FIELD_LON);
  const [stampText, setStampText] = useState('Loading radar…');
  const [hoveredHit, setHoveredHit] = useState<HoveredStationHit | null>(null);

  const boxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);

  const dataRef = useRef(data);
  dataRef.current = data;

  const awcModeRef = useRef(awcMode);
  awcModeRef.current = awcMode;

  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const onCollapseRef = useRef(onCollapse);
  onCollapseRef.current = onCollapse;

  const framesRef = useRef<RadarFrame[]>([]);
  const frameIndexRef = useRef(0);
  const builtKeyRef = useRef<string | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  // Restore saved zoom on client mount without causing SSR hydration mismatch
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem('radarZoom'));
      if (Number.isFinite(saved) && saved > 0) {
        setZoom(clampZoom(saved));
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const markActivity = () => {
    lastActivityRef.current = Date.now();
  };

  const updateZoom = (delta: number) => {
    markActivity();
    setZoom((prev) => {
      const next = clampZoom(prev + delta);
      try {
        localStorage.setItem('radarZoom', String(next));
      } catch {
        // Ignore storage access errors
      }
      return next;
    });
  };

  const resetHome = () => {
    markActivity();
    setCenterLat(FIELD_LAT);
    setCenterLon(FIELD_LON);
    setZoom(DEFAULT_ZOOM);
    try {
      localStorage.setItem('radarZoom', String(DEFAULT_ZOOM));
    } catch {
      // Ignore storage access errors
    }
  };

  // Compute radar timestamp once per poll/state change
  const radarMeta = fresh(data, 'radar', 1800, nowMs);
  const radarValidStr = radarMeta?.meta?.valid;
  const radarStamp = radarValidStr ? Date.parse(radarValidStr) : NaN;
  const metarFetched = data.metar?.fetched;
  const radarIsValid = Number.isFinite(radarStamp) && nowMs - radarStamp <= 1_800_000;

  // Build 13 radar composite frames when projection, radar valid stamp, or METAR batch changes
  useEffect(() => {
    if (awcMode) return;

    if (!radarIsValid) {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
      }
      framesRef.current = [];
      builtKeyRef.current = null;
      setStampText('Radar unavailable or stale');
      return;
    }

    const requestKey = [radarStamp, zoom, centerLat, centerLon, metarFetched].join();
    if (builtKeyRef.current === requestKey && framesRef.current.length === 13) {
      return;
    }

    let cancelled = false;
    framesRef.current = [];
    frameIndexRef.current = 0;

    const scale = zoom < 12 ? 2 : 1;
    const { z, W, H, world, left, top, stations } = projectMap(
      zoom,
      centerLat,
      centerLon,
      scale,
      dataRef.current
    );

    const loadImage = (url: string) =>
      new Promise<HTMLImageElement | null>((resolve) => {
        const im = new Image();
        const t = setTimeout(() => resolve(null), 12000);
        im.onload = () => {
          clearTimeout(t);
          resolve(im);
        };
        im.onerror = () => {
          clearTimeout(t);
          resolve(null);
        };
        im.src = url;
      });

    async function buildLayer(urlForTile: (x: number, y: number) => string): Promise<HTMLCanvasElement | null> {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      const jobs: Promise<boolean>[] = [];
      for (let x = Math.floor(left / 256); x <= Math.floor((left + W - 1) / 256); x++) {
        for (let y = Math.floor(top / 256); y <= Math.floor((top + H - 1) / 256); y++) {
          jobs.push(
            loadImage(urlForTile(x, y)).then((im) => {
              if (im && !cancelled) {
                ctx.drawImage(im, x * 256 - left, y * 256 - top, 256, 256);
              }
              return Boolean(im);
            })
          );
        }
      }
      const results = await Promise.all(jobs);
      return results.every(Boolean) ? c : null;
    }

    const esriUrl = (name: string) => (x: number, y: number) =>
      `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${name}/MapServer/tile/${z}/${y}/${x}`;

    void (async () => {
      const [base, labels] = await Promise.all([
        buildLayer(esriUrl('World_Dark_Gray_Base')),
        buildLayer(esriUrl('World_Dark_Gray_Reference')),
      ]);
      if (cancelled) return;

      const frames: RadarFrame[] = [];
      for (let i = 12; i >= 0; i--) {
        if (cancelled) return;
        const t = new Date(radarStamp - i * 300000);
        const key = t.toISOString().slice(0, 16).replace(/[-T:]/g, '');
        const radar = await buildLayer(
          (x, y) =>
            `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/ridge::USCOMP-N0Q-${key}/${z}/${x}/${y}.png`
        );
        if (cancelled) return;

        if (base && radar) {
          const c = document.createElement('canvas');
          c.width = W;
          c.height = H;
          const ctx = c.getContext('2d');
          if (!ctx) continue;

          ctx.drawImage(base, 0, 0);
          ctx.globalAlpha = RADAR_OPACITY;
          ctx.drawImage(radar, 0, 0);
          ctx.globalAlpha = 1;
          if (labels) ctx.drawImage(labels, 0, 0);

          // 1. Range rings around 50R
          const home = stations.find((s) => s.id === RADAR_AIRPORTS[0].id);
          if (home) {
            ctx.strokeStyle = '#b6cadd88';
            ctx.lineWidth = scale;
            ctx.setLineDash([4 * scale, 4 * scale]);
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
            ctx.setLineDash([]);
          }

          // 2. Wind barbs (skip 50R)
          for (const s of stations) {
            if (s.id !== '50R') drawWindBarb(ctx, s.x, s.y, s.m, scale);
          }

          // 3. Station dots
          for (const s of stations) {
            ctx.fillStyle = s.color;
            ctx.beginPath();
            ctx.arc(s.x, s.y, 5.5 * scale, 0, Math.PI * 2);
            ctx.fill();
          }

          // 4. Station labels
          ctx.save();
          ctx.font = `bold ${11 * scale}px sans-serif`;
          ctx.strokeStyle = '#081827';
          ctx.lineWidth = 3 * scale;
          ctx.lineJoin = 'round';
          for (const s of stations) {
            const pos = stationLabelPos(s, scale);
            ctx.textAlign = pos.align;
            ctx.textBaseline = pos.baseline;
            ctx.fillStyle = s.color;
            ctx.strokeText(s.id, pos.x, pos.y);
            ctx.fillText(s.id, pos.x, pos.y);
          }
          ctx.restore();

          frames.push({ c, t });
          framesRef.current = frames.slice();
        }
      }

      if (cancelled) return;
      builtKeyRef.current = requestKey;
      if (!frames.length) {
        setStampText('Radar tiles unavailable');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [awcMode, radarIsValid, radarStamp, zoom, centerLat, centerLon, metarFetched]);

  // 700 ms animation loop
  useEffect(() => {
    const id = setInterval(() => {
      const frames = framesRef.current;
      const canvas = canvasRef.current;
      if (!canvas || !frames.length || awcModeRef.current) return;

      const f = frames[pausedRef.current ? frames.length - 1 : frameIndexRef.current++ % frames.length];
      if (Date.now() - f.t.getTime() > 5_400_000) {
        setStampText('Radar stale');
        return;
      }

      if (canvas.width !== f.c.width || canvas.height !== f.c.height) {
        canvas.width = f.c.width;
        canvas.height = f.c.height;
      }
      canvas.getContext('2d')?.drawImage(f.c, 0, 0);
      const latest = frames[frames.length - 1].t;
      setStampText(
        `${localTime(f.t)} ${tzAbbr(f.t)} • frame | latest ${localTime(latest)} ${tzAbbr(latest)} • Dark map`
      );
    }, 700);

    return () => clearInterval(id);
  }, []);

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
        setAwcMode(false);
        setPaused(false);
        setCenterLat(FIELD_LAT);
        setCenterLon(FIELD_LON);
        setZoom(DEFAULT_ZOOM);
        try {
          localStorage.setItem('radarZoom', String(DEFAULT_ZOOM));
        } catch {
          // Ignore storage access errors
        }
        onCollapseRef.current();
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
  }, []);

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

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rb = boxRef.current;
    if (!rb) return;
    if (awcMode || dragStartRef.current) {
      setHoveredHit(null);
      return;
    }
    const hit = findHoveredStation(rb, e.clientX, e.clientY, zoom, centerLat, centerLon, dataRef.current);
    rb.style.cursor = hit ? 'pointer' : '';
    setHoveredHit(hit);
  };

  const handlePointerLeave = () => {
    if (boxRef.current) boxRef.current.style.cursor = '';
    setHoveredHit(null);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const rb = boxRef.current;
    if (!rb || awcMode) return;
    setHoveredHit(null);
    rb.style.cursor = 'grabbing';
    rb.setPointerCapture(e.pointerId);
    dragStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const rb = boxRef.current;
    if (!rb) return;
    rb.style.cursor = '';
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (!start) return;

    const dx = ((e.clientX - start.x) * 384) / rb.clientWidth;
    const dy = ((e.clientY - start.y) * 284) / rb.clientHeight;
    if (Math.hypot(dx, dy) < 4) return;

    markActivity();
    setCenterLon((prev) => Math.max(-125, Math.min(-65, prev - (dx * 360) / (256 * 2 ** zoom))));
    setCenterLat((prev) =>
      Math.max(
        20,
        Math.min(50, prev + (dy * 360 * Math.cos((prev * Math.PI) / 180)) / (256 * 2 ** zoom))
      )
    );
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
            <button type="button" onClick={() => updateZoom(-1)}>
              −
            </button>
            <button type="button" onClick={() => updateZoom(1)}>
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
        className={awcMode ? 'awc' : undefined}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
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
