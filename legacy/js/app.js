import { initBurnIn } from './burnin.js';
import { getMockWeather } from './mock.js';
import {
  AWC_URL,
  getRadarState,
  initRadar,
  radarChange,
  radarHome,
  syncRadarBox,
  toggleAWC,
  togglePaused,
} from './radar.js';
import { $, esc, fmt, fresh, num, tile, tzAbbr } from './utils.js';
import {
  advisories,
  aloft,
  cloudsTile,
  condensationAltitude,
  densityAltitude,
  FIELD_ELEV_FT,
  flightCat,
  freezingAltitude,
  horizontalForecast,
  solar,
  trend,
  weatherTile,
  windPanel,
} from './weather.js';

const RADAR_EXPAND_TIMEOUT_MS = 60 * 1000;
const mockParam = new URLSearchParams(location.search).get('mock');

let page = 'weather';
let data = {};
let radarTimer = null;

function clock() {
  const now = new Date();
  $('clock').textContent =
    now.toLocaleString('en-US', {
      timeZone: 'America/Chicago',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }) +
    ` ${tzAbbr(now)} • ` +
    now.toISOString().slice(11, 16).replace(':', '') +
    'Z';
}

function weather() {
  const oldBox = $('radarbox');
  const oldStamp = $('radarstamp');
  const now = Date.now() / 1000;
  const reports = fresh(data, 'metar', 10800) || [];
  let m;

  for (const id of ['KHYI', 'KAUS', 'KBAZ']) {
    const r = reports
      .filter((x) => x.icaoId === id && num(x.obsTime) && now - x.obsTime >= -300 && now - x.obsTime <= 5400)
      .sort((a, b) => b.obsTime - a.obsTime)[0];
    if (r) {
      m = r;
      break;
    }
  }

  const station = m?.icaoId || 'No fresh observation';
  const age = m ? Math.round((now - m.obsTime) / 60) : null;
  const alt = num(m?.altim) ? m.altim * 0.02953 : null;
  const da = densityAltitude(m);
  const wind =
    m?.wspd === 0
      ? 'Calm'
      : num(m?.wdir) && num(m?.wspd)
        ? `${String(m.wdir || 360).padStart(3, '0')}° ${m.wspd}${num(m.wgst) ? 'G' + m.wgst : ''} kt`
        : m?.wdir === 'VRB'
          ? `VRB ${m.wspd ?? '—'}${num(m.wgst) ? 'G' + m.wgst : ''} kt`
          : '—';

  const wxHtml = weatherTile(m);
  const visSub = m
    ? wxHtml
      ? m.visib != null
        ? ''
        : 'Visibility unavailable'
      : m.visib != null
        ? 'No weather reported'
        : 'Visibility unavailable'
    : 'Observation unavailable';
  const condAlt = condensationAltitude(m);
  const freezeAlt = freezingAltitude(m);
  const fmtEstAlt = (z) => (z <= FIELD_ELEV_FT ? 'Surface' : z.toLocaleString() + "'");
  const tempLines = m
    ? [
        num(m.temp) ? Math.round((m.temp * 9) / 5 + 32) + '°F' : 'Temperature unavailable',
        freezeAlt !== null && freezeAlt <= 18000 ? 'Est. freezing alt: ' + fmtEstAlt(freezeAlt) : '',
      ]
    : 'Observation unavailable';
  const dewpLines = m
    ? num(m.dewp)
      ? [
          num(m.temp) ? 'Spread ' + Math.round(m.temp - m.dewp) + '°C' : '',
          condAlt !== null ? 'Est. cloud base: ' + fmtEstAlt(condAlt) : '',
        ]
      : 'Dewpoint unavailable'
    : 'Observation unavailable';
  const daSub = m
    ? num(da)
      ? 'MSL'
      : 'Density alt unavailable'
    : 'Observation unavailable';
  const altSub = m
    ? alt === null
      ? 'Altimeter unavailable'
      : 'inHg' + trend(m, reports)
    : 'Observation unavailable';

  const tafRaw = fresh(data, 'taf', 43200);
  const taf = typeof tafRaw === 'string' ? tafRaw.trim() : '';
  const { awcMode, paused } = getRadarState();

  $('main').innerHTML =
    `<div class="muted">` +
    `${m ? `<span class="stationlabel">${esc(station)} Weather</span> <span class="flightbadge ${flightCat(m).toLowerCase()}">${esc(flightCat(m))}</span>` : esc(station)} ` +
    `${
      m
        ? '• <span style="color:' +
          (age > 60 ? '#ff5555' : age > 45 ? '#ffd740' : 'inherit') +
          '">' +
          age +
          ' min old</span> • Feed checked ' +
          Math.max(0, Math.floor((now - data.metar.fetched) / 60)) +
          ' min ago'
        : '• Current METAR unavailable'
    }` +
    `</div>` +
    `<div class="grid">` +
    `${cloudsTile(m)}` +
    `<div class="tilestack${wxHtml ? ' compact-top' : ''}">` +
    `${tile('Visibility', m?.visib != null ? m.visib + ' SM' : '—', visSub)}` +
    `${wxHtml}` +
    `</div>` +
    `${windPanel(m, wind)}` +
    `<div class="tilestack">` +
    `${tile('Temp', m && num(m.temp) ? fmt(m.temp, '°C') : '—', tempLines)}` +
    `${tile('Dewpoint', m && num(m.dewp) ? fmt(m.dewp, '°C') : '—', dewpLines)}` +
    `</div>` +
    `<div class="tilestack">` +
    `${tile('Altimeter', alt === null ? '—' : alt.toFixed(2) + '"', altSub)}` +
    `${tile('Est. density alt', fmt(da, "'"), daSub)}` +
    `</div>` +
    `<div class="tile daylight"><h2>Daylight</h2><div>${solar()}</div></div>` +
    `</div>` +
    `<div class="dashboard">` +
    `<div class="leftstack">` +
    `<section><h2>Next 6 hours • NWS forecast</h2>${horizontalForecast(data)}</section>` +
    `<section class="advisory"><h2>Aviation advisories · 50 NM</h2>${advisories(data)}</section>` +
    `<div class="bottomreports">` +
    `<section><h2>Winds aloft • GFS / MSL</h2><div>${aloft(data)}</div></section>` +
    `<section class="reportbox">` +
    `<h2>Raw aviation reports</h2>` +
    `<pre>${esc(m?.rawOb || 'METAR unavailable')}</pre>` +
    `<pre>${esc(
      taf ||
        (data.taf?.error
          ? 'TAF feed error — retrying'
          : !data.taf?.fetched
            ? 'Loading TAF…'
            : 'KAUS TAF unavailable')
    )}</pre>` +
    `</section>` +
    `</div>` +
    `</div>` +
    `<section class="radarpanel">` +
    `<h2>Regional radar</h2>` +
    `<div class="radartools">` +
    `<button data-radar-action="toggle-awc">${awcMode ? 'Local Radar' : 'NOAA Aviation Weather'}</button>` +
    `<a target="_blank" rel="noopener" href="${AWC_URL}">Open NOAA</a>` +
    `${
      awcMode
        ? ''
        : `<button data-radar-action="zoom-out">−</button>` +
          `<button data-radar-action="zoom-in">+</button>` +
          `<button data-radar-action="home">Home</button>`
    }` +
    `<button data-radar-action="expand">${page === 'radar' ? 'Back' : 'Expand'}</button>` +
    `${awcMode ? '' : `<button data-radar-action="pause">${paused ? 'Play' : 'Pause'}</button>`}` +
    `</div>` +
    `<div id="radarbox"><canvas width="384" height="284"></canvas></div>` +
    `<div id="radarstamp">Loading radar…</div>` +
    `<div class="legend" style="${awcMode ? 'display:none' : ''}">` +
    `<span style="color:#00c853">● VFR</span>` +
    `<span style="color:#2979ff">● MVFR</span>` +
    `<span style="color:#ff4545">● IFR</span>` +
    `<span style="color:#e040fb">● LIFR</span>` +
    `<span>● Unknown</span>` +
    `<span style="color:#ffffff">━ Wind</span>` +
    `<span style="color:#ff4545">━ Gust</span>` +
    `</div>` +
    `<small>${awcMode ? 'NOAA Aviation Weather Center · native map' : 'IEM NEXRAD / Esri • 25/50 NM rings'}</small>` +
    `</section>` +
    `</div>`;

  if (oldBox && oldStamp) {
    $('radarbox').replaceWith(oldBox);
    $('radarstamp').replaceWith(oldStamp);
  }

  syncRadarBox($('radarbox'));
}

function render() {
  document.body.classList.toggle('radarfull', page === 'radar');
  weather();
}

function show(p) {
  if (radarTimer) {
    clearTimeout(radarTimer);
    radarTimer = null;
  }
  page = p === 'radar' ? 'radar' : 'weather';
  if (page === 'radar') {
    radarTimer = setTimeout(() => {
      radarTimer = null;
      if (page === 'radar') show('weather');
    }, RADAR_EXPAND_TIMEOUT_MS);
  }
  render();
}

async function refresh() {
  const mockData = mockParam ? getMockWeather(mockParam) : null;
  if (mockData) {
    data = mockData;
    render();
    return;
  }
  try {
    const r = await fetch('/api/weather');
    if (!r.ok) throw Error('Weather request failed');
    data = await r.json();
  } catch (e) {}
  render();
}

$('main').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-radar-action]');
  if (!btn) return;
  switch (btn.dataset.radarAction) {
    case 'toggle-awc':
      toggleAWC();
      break;
    case 'zoom-out':
      radarChange(-1);
      break;
    case 'zoom-in':
      radarChange(1);
      break;
    case 'home':
      radarHome();
      break;
    case 'expand':
      show(page === 'radar' ? 'weather' : 'radar');
      break;
    case 'pause':
      btn.textContent = togglePaused() ? 'Play' : 'Pause';
      break;
  }
});

setInterval(clock, 1000);
clock();

initRadar({
  getData: () => data,
  onRender: render,
  onReset: () => {
    if (page !== 'weather') {
      show('weather');
      return true;
    }
    return false;
  },
});
initBurnIn();

refresh();
setInterval(refresh, 30000);
show('weather');
