import { initBurnIn } from './burnin.js';
import {
  AWC_URL,
  getRadarState,
  initRadar,
  radarChange,
  radarHome,
  syncRadarBox,
  toggleAWC,
  toggleOpacity,
  togglePaused,
} from './radar.js';
import { $, esc, fmt, fresh, num, tile } from './utils.js';
import {
  advisories,
  aloft,
  ceilingDisplay,
  densityAltitude,
  flightCat,
  horizontalForecast,
  solar,
  trend,
  windPanel,
} from './weather.js';

let page = 'weather';
let data = {};

function clock() {
  $('clock').textContent =
    new Date().toLocaleString('en-US', {
      timeZone: 'America/Chicago',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }) +
    ' CT • ' +
    new Date().toISOString().slice(11, 16) +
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
        ? `${String(m.wdir || 360).padStart(3, '0')}° ${m.wspd} kt${num(m.wgst) ? ' G' + m.wgst : ''}`
        : m?.wdir === 'VRB'
          ? `VRB ${m.wspd ?? '—'} kt`
          : '—';

  const tafRaw = fresh(data, 'taf', 43200);
  const taf = typeof tafRaw === 'string' ? tafRaw.trim() : '';
  const { awcMode, opacity, paused } = getRadarState();

  $('main').innerHTML =
    `<div class="muted">` +
    `${m ? `<span class="flightbadge ${flightCat(m).toLowerCase()}">${esc(station)} ${flightCat(m)}</span>` : esc(station)} ` +
    `${
      m
        ? '• <span style="color:' +
          (age >= 90 ? '#ff5555' : age >= 75 ? '#ffd740' : 'inherit') +
          '">' +
          age +
          ' min old</span> • 532 ft • RWY 18/36 • Feed checked ' +
          Math.max(0, Math.floor((now - data.metar.fetched) / 60)) +
          ' min ago'
        : '• Current METAR unavailable'
    }` +
    `</div>` +
    `<div class="grid">` +
    `${tile('Ceiling', ceilingDisplay(m)[0], ceilingDisplay(m)[1] + ' • ' + station)}` +
    `${tile('Visibility', m?.visib != null ? m.visib + ' SM' : '—', station + ' • ' + (m?.wxString || 'No weather reported'))}` +
    `${windPanel(m, station, wind)}` +
    `${tile(
      'Temp / dew',
      m ? fmt(m.temp, '°') + ' / ' + fmt(m.dewp, '°') + 'C' : '—',
      station +
        (num(m?.temp) && num(m?.dewp)
          ? ' • ' + Math.round((m.temp * 9) / 5 + 32) + '°F • Spread ' + Math.round(m.temp - m.dewp) + '°C'
          : '')
    )}` +
    `${tile('Est. density alt', fmt(da, ' ft'), 'MSL • ' + station + ' weather')}` +
    `${tile('Altimeter', alt === null ? '—' : alt.toFixed(2), station + ' • inHg' + trend(m, reports))}` +
    `</div>` +
    `<div class="dashboard">` +
    `<div class="leftstack">` +
    `<section><h2>Next 6 hours • NWS forecast</h2>${horizontalForecast(data)}</section>` +
    `<section class="advisory"><h2>Aviation advisories · 50 NM</h2>${advisories(data)}</section>` +
    `<div class="bottomreports">` +
    `<section><h2>Winds aloft • GFS / MSL</h2><div>${aloft(data)}</div></section>` +
    `<section class="daylight"><h2>Daylight • local time</h2><div>${solar()}</div></section>` +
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
    `<h2>Regional radar • 50R</h2>` +
    `<div class="radartools">` +
    `<button data-radar-action="toggle-awc">${awcMode ? 'Local Radar' : 'NOAA Aviation Weather'}</button>` +
    `<a target="_blank" rel="noopener" href="${AWC_URL}">Open NOAA</a>` +
    `${
      awcMode
        ? ''
        : `<button data-radar-action="zoom-out">−</button>` +
          `<button data-radar-action="zoom-in">+</button>` +
          `<button data-radar-action="home">Home</button>` +
          `<button data-radar-action="opacity">Opacity ${Math.round(opacity * 100)}%</button>`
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
  page = p === 'radar' ? 'radar' : 'weather';
  render();
}

async function refresh() {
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
    case 'opacity':
      toggleOpacity();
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
});
initBurnIn();

refresh();
setInterval(refresh, 30000);
show('weather');
