import { $, fresh, local } from './utils.js';
import { flightCat } from './weather.js';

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

let awcMode = false;
let awcSince = 0;
let sectional = false;
let opacity = 0.8;
let chartStatus = '';
let zoom = Number(localStorage.getItem('radarZoom')) || 8;
let centerLat = 29.8503;
let centerLon = -97.6724;
let paused = false;

let inlineKey = null;
let inlineFrames = [];
let inlineIndex = 0;
let inlineBusy = false;

zoom = Math.max(sectional ? 8 : 6, Math.min(12, zoom));

export function getRadarState() {
  return { awcMode, opacity, paused, sectional };
}

export function toggleAWC() {
  awcMode = !awcMode;
  awcSince = Date.now();
  onRender();
}

export function toggleChart() {
  sectional = !sectional;
  localStorage.setItem('sectional14', sectional ? 'on' : 'off');
  radarChange(0);
  onRender();
}

export function toggleOpacity() {
  opacity = opacity === 0.5 ? 0.8 : opacity === 0.8 ? 0 : 0.5;
  radarChange(0);
  onRender();
}

export function togglePaused() {
  paused = !paused;
  return paused;
}

export function radarChange(d) {
  zoom = Math.max(sectional ? 8 : 6, Math.min(12, zoom + d));
  localStorage.setItem('radarZoom', zoom);
  inlineKey = null;
  inlineFrames = [];
  inlineRadar();
}

export function radarHome() {
  centerLat = 29.8503;
  centerLon = -97.6724;
  zoom = 8;
  radarChange(0);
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

  const requestKey = [stamp, zoom, centerLat, centerLon, data.metar?.fetched, sectional, opacity].join();
  if (inlineKey === requestKey && inlineFrames.length === 13 && (!sectional || chartStatus.startsWith('FAA'))) {
    return;
  }

  inlineBusy = true;
  const scale = zoom < 12 ? 2 : 1;
  const z = zoom + (scale === 2 ? 1 : 0);
  const W = 384 * scale;
  const H = 284 * scale;
  const world = 256 * 2 ** z;
  const px = ((centerLon + 180) / 360) * world;
  const py = ((1 - Math.asinh(Math.tan((centerLat * Math.PI) / 180)) / Math.PI) / 2) * world;
  const left = px - W / 2;
  const top = py - H / 2;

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
        ctx.globalAlpha = opacity;
        ctx.drawImage(radar, 0, 0);
        ctx.globalAlpha = 1;
        if (labels) ctx.drawImage(labels, 0, 0);

        for (const [id, lat, lon, metarId = id] of AIRPORTS) {
          const x = ((lon + 180) / 360) * world - left;
          const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world - top;

          if (id === '50R') {
            ctx.strokeStyle = '#b6cadd88';
            ctx.setLineDash([4 * scale, 4 * scale]);
            for (const nm of [25, 50]) {
              ctx.beginPath();
              ctx.arc(x, y, (nm * world) / (21600 * Math.cos((lat * Math.PI) / 180)), 0, Math.PI * 2);
              ctx.stroke();
            }
            ctx.setLineDash([]);
          }

          const m = (fresh(getData(), 'metar', 1800) || [])
            .filter((r) => r.icaoId === metarId && Date.now() / 1000 - r.obsTime < 5400)
            .sort((a, b) => b.obsTime - a.obsTime)[0];
          const color =
            { VFR: '#00c853', MVFR: '#2979ff', IFR: '#ff4545', LIFR: '#e040fb' }[flightCat(m)] || '#aab5bf';
          ctx.fillStyle = id === '50R' ? '#ffdc83' : color;
          ctx.beginPath();
          ctx.arc(x, y, 5.5 * scale, 0, Math.PI * 2);
          ctx.fill();
          ctx.font = `bold ${11 * scale}px sans-serif`;
          ctx.strokeStyle = '#081827';
          ctx.lineWidth = 3 * scale;
          ctx.strokeText(id, x + 6 * scale, y - 4 * scale);
          ctx.fillText(id, x + 6 * scale, y - 4 * scale);
        }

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

export function syncRadarBox(rb) {
  let frame = rb.querySelector('iframe');
  if (awcMode && !frame) {
    frame = document.createElement('iframe');
    frame.src = AWC_URL;
    frame.title = 'Aviation Weather Center GFA';
    rb.append(frame);
  }
  if (!awcMode && frame) frame.remove();
  rb.classList.toggle('awc', awcMode);
  $('radarstamp').style.display = awcMode ? 'none' : '';

  rb.onpointerdown = (e) => {
    rb.setPointerCapture(e.pointerId);
    rb.dataset.x = e.clientX;
    rb.dataset.y = e.clientY;
  };

  rb.onpointerup = (e) => {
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
    $('radarstamp').textContent =
      local(f.t) +
      ' CT • frame | latest ' +
      local(inlineFrames[inlineFrames.length - 1].t) +
      ' CT • ' +
      chartStatus;
  }, 700);

  document.addEventListener('pointermove', () => {
    if (awcMode) awcSince = Date.now();
  });

  setInterval(() => {
    if (
      awcMode &&
      Date.now() - awcSince > 300000 &&
      document.activeElement?.tagName !== 'IFRAME' &&
      !$('radarbox')?.matches(':hover')
    ) {
      awcMode = false;
      onRender();
    }
  }, 1000);
}
