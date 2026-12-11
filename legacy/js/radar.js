import { $, esc, fresh, local, num, tzAbbr } from './utils.js';
import { flightCat } from './weather.js';

const BARB_COLOR = '#ffffff';
const GUST_COLOR = '#ff4545';
const BARB_OUTLINE = '#081827';

function buildBarbFeathers(wspd, wgst) {
  const sRounded = Math.round(wspd / 5) * 5;
  const gRounded = num(wgst) && wgst > wspd ? Math.round(wgst / 5) * 5 : sRounded;

  const sFifties = Math.floor(sRounded / 50);
  const sTens = Math.floor((sRounded % 50) / 10);
  const sFives = Math.floor((sRounded % 10) / 5);

  const gFifties = Math.floor(gRounded / 50);
  const gTens = Math.floor((gRounded % 50) / 10);
  const gFives = Math.floor((gRounded % 10) / 5);

  const feathers = [];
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

function drawWindBarb(ctx, x, y, m, scale) {
  if (!m || !num(m.wspd)) return;

  const dotR = 5.5 * scale;

  // Calm winds: concentric white ring around station dot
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

  // Variable or missing direction: no directional barb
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

  const traceFeather = (pos, f, halfOnly = false) => {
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

  // Pass 1: dark outline for staff and all feathers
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

  // Pass 2: foreground white staff + white/red feathers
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
      // Full barb: red outer half + white inner half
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

function stationLabelPos(s, scale) {
  const hasBarb = s.id !== '50R' && s.m && num(s.m.wspd) && s.m.wspd > 0 && num(s.m.wdir);
  if (hasBarb) {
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

export const AWC_URL =
  'https://aviationweather.gov/gfa/?tab=obs&center=29.8503%2C-97.6724&zoom=8&basemap=vfrChart&autoRefresh=5';

const AIRPORTS = [
  ['50R', 29.8503, -97.6724],
  ['KHYI', 29.8936, -97.8647],
  ['KAUS', 30.1945, -97.6699],
  ['KBAZ', 29.7045, -98.0422],
  ['KEDC', 30.3975, -97.5664],
  ['KGTU', 30.6788, -97.6794],
  ['KSSF', 29.337, -98.471],
  ['KSAT', 29.5337, -98.4698],
  ['T20', 29.5291, -97.4643, 'KT20'],
  ['3T5', 29.908, -96.95, 'K3T5'],
  ['KGYB', 30.1693, -96.98],
];

let getData = () => ({});
let onRender = () => {};
let onReset = () => false;

const IDLE_RESET_TIMEOUT_MS = 5 * 60 * 1000;
const RADAR_OPACITY = 0.5;
const DEFAULT_LAT = 29.8503;
const DEFAULT_LON = -97.6724;
const DEFAULT_ZOOM = 8;

let awcMode = false;
let lastActivity = Date.now();
let sectional = false;
let chartStatus = '';
let zoom = Number(localStorage.getItem('radarZoom')) || DEFAULT_ZOOM;
let centerLat = DEFAULT_LAT;
let centerLon = DEFAULT_LON;
let paused = false;

let inlineKey = null;
let inlineFrames = [];
let inlineIndex = 0;
let inlineBusy = false;

zoom = Math.max(sectional ? 8 : 6, Math.min(12, zoom));

export function getRadarState() {
  return { awcMode, paused, sectional };
}

export function toggleAWC() {
  awcMode = !awcMode;
  lastActivity = Date.now();
  onRender();
}

export function toggleChart() {
  sectional = !sectional;
  localStorage.setItem('sectional14', sectional ? 'on' : 'off');
  radarChange(0);
  onRender();
}

export function togglePaused() {
  paused = !paused;
  lastActivity = Date.now();
  return paused;
}

export function radarChange(d) {
  lastActivity = Date.now();
  zoom = Math.max(sectional ? 8 : 6, Math.min(12, zoom + d));
  localStorage.setItem('radarZoom', zoom);
  inlineKey = null;
  inlineFrames = [];
  inlineRadar();
}

export function radarHome() {
  centerLat = DEFAULT_LAT;
  centerLon = DEFAULT_LON;
  zoom = DEFAULT_ZOOM;
  radarChange(0);
}

function resetRadarDefaults() {
  const viewChanged =
    sectional ||
    zoom !== DEFAULT_ZOOM ||
    centerLat !== DEFAULT_LAT ||
    centerLon !== DEFAULT_LON;
  const modeChanged = awcMode || paused;
  if (!viewChanged && !modeChanged) {
    onReset();
    return;
  }

  awcMode = false;
  paused = false;
  sectional = false;
  if (viewChanged) {
    centerLat = DEFAULT_LAT;
    centerLon = DEFAULT_LON;
    zoom = DEFAULT_ZOOM;
    localStorage.setItem('radarZoom', zoom);
    inlineKey = null;
    inlineFrames = [];
  }
  if (!onReset()) onRender();
}

export function inlineRadar() {
  const box = $('radarbox');
  if (!box || inlineBusy || awcMode) return;

  const data = getData();
  const stamp = Date.parse(fresh(data, 'radar', 1800)?.meta?.valid);
  if (!Number.isFinite(stamp) || Date.now() - stamp > 1800000) {
    $('radarstamp').textContent = 'Radar unavailable or stale';
    box.querySelector('canvas').getContext('2d').clearRect(0, 0, 768, 568);
    inlineFrames = [];
    inlineKey = null;
    return;
  }

  const requestKey = [stamp, zoom, centerLat, centerLon, data.metar?.fetched, sectional].join();
  if (inlineKey === requestKey && inlineFrames.length === 13 && (!sectional || chartStatus.startsWith('FAA'))) {
    return;
  }

  inlineBusy = true;
  const scale = zoom < 12 ? 2 : 1;
  const { z, W, H, world, left, top, stations } = projectMap(zoom, centerLat, centerLon, scale);

  const load = (url) =>
    new Promise((resolve) => {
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

  async function layer(url) {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    const jobs = [];
    for (let x = Math.floor(left / 256); x <= Math.floor((left + W - 1) / 256); x++) {
      for (let y = Math.floor(top / 256); y <= Math.floor((top + H - 1) / 256); y++) {
        jobs.push(
          load(url(x, y)).then((im) => {
            if (im) ctx.drawImage(im, x * 256 - left, y * 256 - top, 256, 256);
            return !!im;
          })
        );
      }
    }
    return (await Promise.all(jobs)).every(Boolean) ? c : null;
  }

  const esri = (name) => (x, y) =>
    `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${name}/MapServer/tile/${z}/${y}/${x}`;

  (async () => {
    const want = sectional;
    let base = want
      ? await layer(
          (x, y) =>
            `https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/VFR_Sectional/MapServer/tile/${z}/${y}/${x}`
        )
      : null;
    chartStatus = base
      ? 'FAA sectional • currency unverified'
      : want
        ? 'Sectional unavailable • dark map'
        : 'Dark map';
    let labels = null;
    if (!base) {
      base = await layer(esri('World_Dark_Gray_Base'));
      labels = await layer(esri('World_Dark_Gray_Reference'));
    }

    const frames = [];
    for (let i = 12; i >= 0; i--) {
      const t = new Date(stamp - i * 300000);
      const key = t.toISOString().slice(0, 16).replace(/[-T:]/g, '');
      const radar = await layer(
        (x, y) =>
          `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/ridge::USCOMP-N0Q-${key}/${z}/${x}/${y}.png`
      );
      if (base && radar) {
        const c = document.createElement('canvas');
        c.width = W;
        c.height = H;
        const ctx = c.getContext('2d');
        ctx.drawImage(base, 0, 0);
        ctx.globalAlpha = RADAR_OPACITY;
        ctx.drawImage(radar, 0, 0);
        ctx.globalAlpha = 1;
        if (labels) ctx.drawImage(labels, 0, 0);

        // 1. Range rings around 50R
        const home = stations.find((s) => s.id === '50R');
        if (home) {
          ctx.strokeStyle = '#b6cadd88';
          ctx.lineWidth = scale;
          ctx.setLineDash([4 * scale, 4 * scale]);
          for (const nm of [25, 50]) {
            ctx.beginPath();
            ctx.arc(home.x, home.y, (nm * world) / (21600 * Math.cos((home.lat * Math.PI) / 180)), 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.setLineDash([]);
        }

        // 2. Wind barbs (skip 50R — no on-field METAR)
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
        inlineFrames = frames.slice();
      }
    }

    inlineKey = requestKey;
    if (!frames.length && $('radarstamp')) {
      $('radarstamp').textContent = 'Radar tiles unavailable';
    }
  })().finally(() => {
    inlineBusy = false;
  });
}

function projectMap(zoomLevel, lat, lon, scale) {
  const z = zoomLevel + (scale === 2 ? 1 : 0);
  const W = 384 * scale;
  const H = 284 * scale;
  const world = 256 * 2 ** z;
  const px = ((lon + 180) / 360) * world;
  const py = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world;
  const left = px - W / 2;
  const top = py - H / 2;
  const metars = fresh(getData(), 'metar', 1800) || [];
  const nowSec = Date.now() / 1000;
  const stations = AIRPORTS.map(([id, sLat, sLon, metarId = id]) => {
    const x = ((sLon + 180) / 360) * world - left;
    const y = ((1 - Math.asinh(Math.tan((sLat * Math.PI) / 180)) / Math.PI) / 2) * world - top;
    const m = metars
      .filter((r) => r.icaoId === metarId && nowSec - r.obsTime < 5400)
      .sort((a, b) => b.obsTime - a.obsTime)[0];
    const cat = flightCat(m);
    const color = { VFR: '#00c853', MVFR: '#2979ff', IFR: '#ff4545', LIFR: '#e040fb' }[cat] || '#aab5bf';
    return { id, lat: sLat, x, y, m, cat, color: id === '50R' ? '#ffdc83' : color };
  });
  return { z, W, H, world, left, top, stations };
}

function radarBoxGeometry(rb) {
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

function findHoveredStation(rb, clientX, clientY) {
  const geom = radarBoxGeometry(rb);
  if (!geom) return null;
  const { rect, drawW, drawH, offsetX, offsetY } = geom;
  const cursorX = clientX - rect.left;
  const cursorY = clientY - rect.top;
  const { stations } = projectMap(zoom, centerLat, centerLon, 1);

  let best = null;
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

function renderStationTooltip(tip, hit) {
  if (!hit) {
    tip.hidden = true;
    return;
  }
  const { s, boxX, boxY, rect } = hit;
  const m = s.m;
  if (s.id === '50R' && !m) {
    tip.innerHTML =
      `<div class="tiphead"><b>50R</b></div>` +
      `<div class="tipmeta">Lockhart Municipal • No on-field METAR</div>`;
  } else if (!m) {
    tip.innerHTML =
      `<div class="tiphead"><b>${esc(s.id)}</b></div>` +
      `<div class="tipmeta">Current METAR unavailable</div>`;
  } else {
    const age = Math.max(0, Math.round((Date.now() / 1000 - m.obsTime) / 60));
    const badge =
      s.cat !== 'Unknown'
        ? `<span class="flightbadge ${s.cat.toLowerCase()}">${esc(s.cat)}</span>`
        : '';
    tip.innerHTML =
      `<div class="tiphead"><b>${esc(s.id)}</b>${badge}<span class="tipage">${age} min old</span></div>` +
      `<pre class="tipmetar">${esc(m.rawOb || 'METAR details unavailable')}</pre>`;
  }
  tip.hidden = false;

  const tipW = tip.offsetWidth;
  const tipH = tip.offsetHeight;
  const margin = 8;
  const left =
    boxX + 14 + tipW <= rect.width - margin
      ? boxX + 14
      : Math.max(margin, boxX - tipW - 14);
  const top =
    boxY - tipH - 10 >= margin
      ? boxY - tipH - 10
      : Math.min(rect.height - tipH - margin, boxY + 14);
  tip.style.left = Math.round(left) + 'px';
  tip.style.top = Math.round(Math.max(margin, top)) + 'px';
}

export function syncRadarBox(rb) {
  let frame = rb.querySelector('iframe');
  if (awcMode && !frame) {
    frame = document.createElement('iframe');
    frame.src = AWC_URL;
    frame.title = 'Aviation Weather Center GFA';
    rb.append(frame);
  }
  if (!awcMode && frame) frame.remove();

  let tip = rb.querySelector('.radartip');
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'radartip';
    tip.hidden = true;
    rb.append(tip);
  }
  if (awcMode) {
    tip.hidden = true;
    rb.style.cursor = '';
  }

  rb.classList.toggle('awc', awcMode);
  $('radarstamp').style.display = awcMode ? 'none' : '';

  rb.onpointermove = (e) => {
    if (awcMode || rb.dataset.x) {
      tip.hidden = true;
      return;
    }
    const hit = findHoveredStation(rb, e.clientX, e.clientY);
    rb.style.cursor = hit ? 'pointer' : '';
    renderStationTooltip(tip, hit);
  };

  rb.onpointerleave = () => {
    tip.hidden = true;
    rb.style.cursor = '';
  };

  rb.onpointerdown = (e) => {
    tip.hidden = true;
    rb.style.cursor = 'grabbing';
    rb.setPointerCapture(e.pointerId);
    rb.dataset.x = e.clientX;
    rb.dataset.y = e.clientY;
  };

  rb.onpointerup = (e) => {
    rb.style.cursor = '';
    if (!rb.dataset.x) return;
    const dx = ((e.clientX - Number(rb.dataset.x)) * 384) / rb.clientWidth;
    const dy = ((e.clientY - Number(rb.dataset.y)) * 284) / rb.clientHeight;
    delete rb.dataset.x;
    if (Math.hypot(dx, dy) < 4) return;
    centerLon = Math.max(-125, Math.min(-65, centerLon - (dx * 360) / (256 * 2 ** zoom)));
    centerLat = Math.max(
      20,
      Math.min(50, centerLat + (dy * 360 * Math.cos((centerLat * Math.PI) / 180)) / (256 * 2 ** zoom))
    );
    radarChange(0);
  };

  inlineRadar();
}

export function initRadar(options) {
  getData = options.getData;
  onRender = options.onRender;
  onReset = options.onReset || (() => false);

  setInterval(() => {
    const box = $('radarbox');
    if (!box || !inlineFrames.length || awcMode) return;

    const f = inlineFrames[paused ? inlineFrames.length - 1 : inlineIndex++ % inlineFrames.length];
    if (Date.now() - f.t.getTime() > 5400000) {
      $('radarstamp').textContent = 'Radar stale';
      return;
    }

    const canvas = box.querySelector('canvas');
    if (canvas.width !== f.c.width || canvas.height !== f.c.height) {
      canvas.width = f.c.width;
      canvas.height = f.c.height;
    }
    canvas.getContext('2d').drawImage(f.c, 0, 0);
    const latest = inlineFrames[inlineFrames.length - 1].t;
    $('radarstamp').textContent =
      `${local(f.t)} ${tzAbbr(f.t)} • frame | latest ${local(latest)} ${tzAbbr(latest)} • ${chartStatus}`;
  }, 700);

  const markActivity = () => {
    lastActivity = Date.now();
  };

  document.addEventListener('pointermove', markActivity);
  document.addEventListener('pointerdown', markActivity);
  document.addEventListener('wheel', markActivity, { passive: true });
  document.addEventListener('keydown', markActivity);
  window.addEventListener('blur', () => {
    setTimeout(() => {
      if (awcMode && document.activeElement?.tagName === 'IFRAME') {
        lastActivity = Date.now();
      }
    }, 0);
  });

  setInterval(() => {
    if (Date.now() - lastActivity >= IDLE_RESET_TIMEOUT_MS) {
      lastActivity = Date.now();
      resetRadarDefaults();
    }
  }, 1000);
}
