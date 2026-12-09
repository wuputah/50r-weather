import { esc, fmt, fresh, local, num } from './utils.js';

function gridRows(data) {
  const g = fresh(data, 'grid', 3600)?.properties;
  if (!g) return '';

  function at(k, t) {
    const a = g[k]?.values || [];
    for (const x of a) {
      const [start, d] = x.validTime.split('/');
      const m = d.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/);
      if (!m) continue;
      const b = Date.parse(start);
      const e = b + (+(m[1] || 0) * 24 * 60 + +(m[2] || 0) * 60 + +(m[3] || 0)) * 60000;
      if (t >= b && t < e) return x.value;
    }
    return null;
  }

  return Array.from({ length: 6 }, (_, i) => {
    const t = Math.ceil(Date.now() / 3600000) * 3600000 + i * 3600000;
    const c = at('ceilingHeight', t);
    const v = at('visibility', t);
    const w = at('windSpeed', t);
    const dir = at('windDirection', t);
    const gust = at('windGust', t);
    const th = at('probabilityOfThunder', t);
    const pop = at('probabilityOfPrecipitation', t);
    const temp = at('temperature', t);
    const cf = num(c) ? c * 3.28084 : null;
    const vs = num(v) ? v / 1609.344 : null;
    const cat = (x, limits) =>
      !num(x) ? '' : x < limits[0] ? 'lifr' : x < limits[1] ? 'ifr' : x <= limits[2] ? 'mvfr' : 'vfr';
    const cc = num(cf)
      ? cf < 500
        ? 'lifr'
        : cf < 1000
          ? 'ifr'
          : cf <= 3000
            ? 'mvfr'
            : 'vfr'
      : null;
    const vc = cat(vs, [1, 3, 5]);
    const rank = ['vfr', 'mvfr', 'ifr', 'lifr'];
    const fc = cc && vc ? rank[Math.max(rank.indexOf(cc), rank.indexOf(vc))] : null;

    return (
      `<tr>` +
      `<td>${local(t)}</td>` +
      `<td class="${num(cf) && cf > 0 ? cat(cf, [500, 1000, 3000]) : ''}">${num(c) ? (c <= 0 ? 'None' : Math.round((c * 3.28084) / 100) * 100 + ' ft') : '—'}</td>` +
      `<td class="${cat(vs, [1, 3, 5])}">${num(v) ? (v / 1609.344).toFixed(1) : '—'}</td>` +
      `<td>${fmt(dir, '°')} ${num(w) ? Math.round(w * 0.539957) : '—'}${num(gust) ? 'G' + Math.round(gust * 0.539957) : ''}</td>` +
      `<td class="${num(pop) && pop >= 40 ? 'precip' : ''}">${fmt(pop, '%')}</td>` +
      `<td class="${num(th) && th >= 20 ? 'thunder' : ''}">${fmt(th, '%')}</td>` +
      `<td>${fmt(temp, '°C')}</td>` +
      `<td class="${fc || ''}">${fc ? fc.toUpperCase() : '—'}</td>` +
      `</tr>`
    );
  }).join('');
}

export function horizontalForecast(data) {
  const rows = gridRows(data);
  if (!rows) return '<p>Forecast unavailable</p>';
  const t = document.createElement('table');
  t.innerHTML = rows;
  const cells = Array.from(t.rows, (r) =>
    Array.from(r.cells, (c) => ({ html: c.innerHTML, cls: c.className }))
  );

  return (
    '<table class="forecast">' +
    ['CT', 'Ceiling AGL', 'Visibility SM', 'Wind kt (true)', 'Precip %', 'Thunder %', 'Temp °C', 'Category']
      .map(
        (label, j) =>
          '<tr><th>' +
          label +
          '</th>' +
          cells.map((r) => '<td class="' + r[j].cls + '">' + r[j].html + '</td>').join('') +
          '</tr>'
      )
      .join('') +
    '</table>'
  );
}

export function ceilingDisplay(m) {
  if (!m) return ['—', 'Observation unavailable'];
  const layers = (m.clouds || []).filter((x) => num(x.base)).sort((a, b) => a.base - b.base);
  const c = layers.find((x) => ['BKN', 'OVC', 'OVX', 'VV'].includes(x.cover));
  if (c) return [c.base.toLocaleString() + ' ft', c.cover + ' • ceiling AGL'];

  const raw = (m.rawOb || '').split(/\bRMK\b/)[0];
  const match = [...raw.matchAll(/\b(BKN|OVC|VV)(\d{3})\b/g)].sort((a, b) => +a[2] - +b[2])[0];
  if (match) return [(+match[2] * 100).toLocaleString() + ' ft', match[1] + ' • ceiling AGL'];

  if (layers.length) {
    return [layers[0].base.toLocaleString() + ' ft', layers[0].cover + ' • lowest layer, no ceiling'];
  }

  const low = [...raw.matchAll(/\b(FEW|SCT)(\d{3})\b/g)].sort((a, b) => +a[2] - +b[2])[0];
  if (low) {
    return [(+low[2] * 100).toLocaleString() + ' ft', low[1] + ' • lowest layer, no ceiling'];
  }

  if (
    /\b(CLR|SKC|NSC|NCD|CAVOK)\b/.test(raw) ||
    (m.clouds || []).some((x) => ['CLR', 'SKC', 'NSC', 'NCD'].includes(x.cover))
  ) {
    return ['CLR', 'No reported ceiling'];
  }

  return ['—', 'Ceiling unavailable'];
}

export function aloft(data) {
  const h = fresh(data, 'aloft', 3600)?.hourly;
  if (!h) return 'Unavailable';

  const i = h.time.reduce(
    (best, x, j) =>
      Math.abs(Date.parse(x + 'Z') - Date.now()) < Math.abs(Date.parse(h.time[best] + 'Z') - Date.now())
        ? j
        : best,
    0
  );

  const a = [1000, 975, 950, 925, 900, 850, 800, 750, 700]
    .map((p) => {
      const get = (k) => h[k + '_' + p + 'hPa']?.[i];
      const z = get('geopotential_height');
      const s = get('wind_speed');
      const d = get('wind_direction');
      const t = get('temperature');
      return [z, s, d, t].every(num)
        ? {
            z: z * 3.28084,
            u: s * Math.sin((d * Math.PI) / 180),
            v: s * Math.cos((d * Math.PI) / 180),
            t,
          }
        : null;
    })
    .filter(Boolean)
    .sort((x, y) => x.z - y.z);

  return (
    '<table><tr><th>MSL ft</th><th>°T</th><th>kt</th><th>°C</th></tr>' +
    [3000, 6000, 8000, 9000, 10000]
      .map((z) => {
        const j = a.findIndex((x) => x.z >= z);
        if (j < 1) {
          return `<tr><td>${z.toLocaleString()}</td><td colspan=3>Unavailable</td></tr>`;
        }
        const l = a[j - 1];
        const r = a[j];
        const q = (z - l.z) / (r.z - l.z);
        const mix = (k) => l[k] + q * (r[k] - l[k]);
        const u = mix('u');
        const v = mix('v');
        const d = Math.round((((Math.atan2(u, v) * 180) / Math.PI + 360) % 360) / 10) * 10 || 360;
        return `<tr><td>${z.toLocaleString()}</td><td>${d}°</td><td>${Math.round(Math.hypot(u, v))}</td><td>${Math.round(mix('t'))}°</td></tr>`;
      })
      .join('') +
    '</table>'
  );
}

export function flightCat(m) {
  if (!m) return 'Unknown';
  if (['VFR', 'MVFR', 'IFR', 'LIFR'].includes(m.fltCat)) return m.fltCat;

  const v = typeof m.visib === 'string' ? parseFloat(m.visib) : m.visib;
  const c = (m.clouds || [])
    .filter((x) => ['BKN', 'OVC', 'VV', 'OVX'].includes(x.cover) && num(x.base))
    .map((x) => x.base);
  const cd = ceilingDisplay(m);
  const base = c.length
    ? Math.min(...c)
    : cd[1].includes('no ceiling') || cd[0] === 'CLR'
      ? Infinity
      : cd[1].includes('ceiling AGL')
        ? parseFloat(cd[0].replace(/,/g, ''))
        : null;

  if (!num(v) || base === null) return 'Unknown';
  return v < 1 || base < 500
    ? 'LIFR'
    : v < 3 || base < 1000
      ? 'IFR'
      : v <= 5 || base <= 3000
        ? 'MVFR'
        : 'VFR';
}

export function trend(m, reports) {
  if (!m || !num(m.altim)) return '';
  const r = reports
    .filter(
      (x) =>
        x.icaoId === m.icaoId &&
        num(x.altim) &&
        m.obsTime - x.obsTime >= 9000 &&
        m.obsTime - x.obsTime <= 12960
    )
    .sort((a, b) => Math.abs(m.obsTime - a.obsTime - 10800) - Math.abs(m.obsTime - b.obsTime - 10800))[0];
  if (!r) return ' • Trend unavailable';
  const d = (m.altim - r.altim) * 0.02953;
  if (Math.abs(d) < 0.005) return ' • Steady (3h)';
  return ` • ${d >= 0.02 ? '↑' : d <= -0.02 ? '↓' : '→'} ${d >= 0 ? '+' : ''}${d.toFixed(2)} in 3h`;
}

export function solar() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (k) => +parts.find((p) => p.type === k).value;
  const day = Date.UTC(get('year'), get('month') - 1, get('day'));

  function times(targetDay) {
    const d = new Date(targetDay);
    const n = (targetDay - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 + 1;
    const g = ((2 * Math.PI) / 365) * (n - 1);
    const eq =
      229.18 *
      (0.000075 +
        0.001868 * Math.cos(g) -
        0.032077 * Math.sin(g) -
        0.014615 * Math.cos(2 * g) -
        0.040849 * Math.sin(2 * g));
    const dec =
      0.006918 -
      0.399912 * Math.cos(g) +
      0.070257 * Math.sin(g) -
      0.006758 * Math.cos(2 * g) +
      0.000907 * Math.sin(2 * g) -
      0.002697 * Math.cos(3 * g) +
      0.00148 * Math.sin(3 * g);
    const lat = (29.8503 * Math.PI) / 180;

    return [91.033, 96].flatMap((z) => {
      const ha =
        (Math.acos(
          (Math.cos((z * Math.PI) / 180) - Math.sin(lat) * Math.sin(dec)) / (Math.cos(lat) * Math.cos(dec))
        ) *
          180) /
        Math.PI;
      return [
        targetDay + (720 - 4 * (-97.6724 + ha) - eq) * 60000,
        targetDay + (720 - 4 * (-97.6724 - ha) - eq) * 60000,
      ];
    });
  }

  const t = times(day);
  return [
    ['Civil dawn', t[2]],
    ['Sunrise', t[0]],
    ['Sunset', t[1]],
    ['Civil dusk', t[3]],
  ]
    .map(([k, v]) => `<div class="solarline"><span>${k}</span><b>${local(v)}</b></div>`)
    .join('');
}

export function advisories(data) {
  const out = [];
  const unknown = [];
  const now = Date.now() / 1000;
  const epoch = (x) => (typeof x === 'number' ? x : Date.parse(x) / 1000);

  for (const k of ['sigmet', 'airmet']) {
    const a = fresh(data, k, 900);
    if (data[k]?.error) unknown.push(k);
    if (!a || a.type !== 'FeatureCollection' || !Array.isArray(a.features)) {
      unknown.push(k);
      continue;
    }

    for (const f of a.features) {
      const r = f.properties || {};
      const g = f.geometry;
      const polys =
        g?.type === 'Polygon'
          ? [g.coordinates]
          : g?.type === 'MultiPolygon'
            ? g.coordinates
            : null;
      if (!polys) {
        if (
          k === 'airmet' &&
          /FZL|FREEZ/i.test(String(r.hazard ?? r.type ?? '')) &&
          ['LineString', 'MultiLineString'].includes(g?.type)
        ) {
          continue;
        }
        unknown.push(k);
        continue;
      }

      let near = false;
      for (const poly of polys) {
        const ring = poly[0];
        if (
          !Array.isArray(ring) ||
          ring.length < 3 ||
          !ring.every((p) => Array.isArray(p) && num(p[0]) && num(p[1]))
        ) {
          unknown.push(k);
          continue;
        }
        const pts = ring.map((p) => [
          (p[0] + 97.6724) * 60 * Math.cos((29.8503 * Math.PI) / 180),
          (p[1] - 29.8503) * 60,
        ]);
        let inside = false;
        let dist = Infinity;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const [x, y] = pts[i];
          const [u, v] = pts[j];
          if ((y > 0) !== (v > 0) && 0 < ((u - x) * -y) / (v - y) + x) inside = !inside;
          const dx = u - x;
          const dy = v - y;
          const q = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)));
          dist = Math.min(dist, Math.hypot(x + q * dx, y + q * dy));
        }
        if (inside || dist <= 50) near = true;
      }
      if (!near) continue;

      const start = epoch(r.validTimeFrom ?? r.validTime ?? r.forecastTime);
      const end = epoch(r.validTimeTo);
      if (k === 'sigmet' && num(end) && end < now) continue;
      if (k === 'sigmet' && num(start) && start > now) continue;
      if (k === 'airmet' && num(start) && Math.abs(now - start) > 5400) continue;
      if (!num(start)) {
        unknown.push(k);
        continue;
      }

      const label = [r.hazard ?? r.airSigmetType ?? r.type, r.severity, r.qualifier]
        .filter((x) => typeof x === 'string')
        .join(' ');
      const level = [r.base ?? r.minFt, r.top ?? r.maxFt].filter((x) => x != null).join('–');
      out.push(
        (k === 'airmet' ? 'G-AIRMET' : 'SIGMET') +
          ' · ' +
          (label.replace(/\bICE MOD\b/i, 'Moderate icing').replace(/\bTURB MOD\b/i, 'Moderate turbulence') ||
            'Advisory') +
          (level ? ' · Levels ' + level : '') +
          ' · ' +
          local(start * 1000) +
          ' CT'
      );
    }
  }

  const msg = [...new Set(out)].map(esc).join(' • ');
  return (
    `<span style="color:${out.length || unknown.length ? '#f0c675' : '#76ce91'}">${msg}` +
    (unknown.length
      ? (msg ? ' • ' : '') +
        'Coverage incomplete — verify (' +
        [...new Set(unknown)].map((k) => (k === 'airmet' ? 'G-AIRMET' : 'SIGMET')).join(', ') +
        ')'
      : out.length
        ? ''
        : 'No matching advisories within 50 NM') +
    `</span>`
  );
}

export function densityAltitude(m) {
  if (!num(m?.altim) || !num(m?.temp) || m.altim < 850 || m.altim > 1100 || m.temp < -80 || m.temp > 60) {
    return null;
  }
  const pressureAlt = 532 + 145442.16 * (1 - Math.pow(m.altim / 1013.25, 0.190263));
  const stationPress = 1013.25 * Math.pow(1 - pressureAlt / 145442.16, 5.25588);
  let vaporPress = 0;
  if (num(m.dewp) && m.dewp >= -80 && m.dewp <= 60) {
    const dewp = Math.min(m.dewp, m.temp);
    vaporPress = 6.1121 * Math.pow(10, (7.5 * dewp) / (237.3 + dewp));
  }
  const virtualTempK = (m.temp + 273.15) / (1 - (vaporPress / stationPress) * 0.378);
  const densityAlt = 145442.16 * (1 - Math.pow((stationPress / 1013.25) / (virtualTempK / 288.15), 0.234969));
  return Math.round(densityAlt);
}

export function windColor(n) {
  return !num(n) ? '#aab5bf' : n <= 10 ? '#00c853' : n < 20 ? '#ffd740' : '#ff4545';
}

export function windPanel(m, station, wind) {
  const wc = windColor(num(m?.wspd) ? Math.max(m.wspd, m.wgst || 0) : null);
  const arrow =
    num(m?.wdir) && m.wspd > 0
      ? `<g transform="rotate(${m.wdir} 60 60)" stroke="${wc}" stroke-width="4" stroke-linecap="round" fill="none"><path d="M60 14V43"/><path d="M51 40L60 55L69 40Z" fill="${wc}" stroke="none"/></g>`
      : m?.wspd === 0
        ? '<circle cx="60" cy="60" r="7" stroke="#5ee3ff" fill="none"/>'
        : '';
  const ticks = Array.from(
    { length: 36 },
    (_, i) => `<path d="M60 13V${i % 3 === 0 ? 19 : 16}" stroke="#8299ad" transform="rotate(${i * 10} 60 60)"/>`
  ).join('');
  const compass =
    `<svg class="windgraphic" viewBox="0 0 120 120" aria-label="Wind from reported true direction">` +
    `<circle cx="60" cy="60" r="47" fill="#0b1c2e" stroke="#7291aa"/>` +
    `${ticks}` +
    `<g fill="white" font-size="10" text-anchor="middle"><text x="60" y="10">N</text><text x="114" y="64">E</text><text x="60" y="118">S</text><text x="6" y="64">W</text></g>` +
    `<g transform="rotate(2 60 60)"><rect x="50" y="23" width="20" height="74" rx="2" fill="#64798a" stroke="#b6cadd"/><path d="M60 40V80" stroke="white" stroke-dasharray="5 5"/><g fill="white" font-size="12" font-weight="bold" text-anchor="middle"><text x="60" y="35">18</text><text x="60" y="93">36</text></g></g>` +
    `${arrow}</svg>`;

  const cards = [182, 2]
    .map((h, i) => {
      const label = `RWY ${i ? 36 : 18}`;
      const valid = num(m?.wdir) && num(m?.wspd);
      if (m?.wspd === 0) return `<div class="windcard"><b>${label}</b><strong>CALM</strong></div>`;
      if (!valid) {
        return `<div class="windcard"><b>${label}</b><strong>${m?.wdir === 'VRB' ? 'VARIABLE' : 'UNAVAILABLE'}</strong></div>`;
      }
      const a = ((m.wdir - h) * Math.PI) / 180;
      const hc = Math.cos(a);
      const xc = Math.sin(a);
      const H = Math.round(m.wspd * Math.abs(hc));
      const X = Math.round(m.wspd * Math.abs(xc));
      const g = num(m.wgst);
      const side = xc > 0 ? 'from right' : 'from left';
      const tail = hc < 0;
      return (
        `<div class="windcard">` +
        `<b>${label}${H >= 2 && !tail ? ' · <span class="favored">FAVORED</span>' : ''}</b>` +
        `<strong class="${tail ? 'tailwind' : 'headwind'}">${H} kt ${tail ? 'tailwind' : 'headwind'}</strong>` +
        `<span style="color:${windColor(Math.max(X, g ? Math.round(m.wgst * Math.abs(xc)) : 0))}">${X} kt crosswind${X ? ' · ' + side : ''}</span>` +
        `${g ? `<small>Gust: ${Math.round(m.wgst * Math.abs(hc))} ${tail ? 'tail' : 'head'} / ${Math.round(m.wgst * Math.abs(xc))} cross kt</small>` : ''}` +
        `</div>`
      );
    })
    .join('');

  return (
    `<div class="tile windtile">` +
    `<h2>Wind / runway 18–36</h2>` +
    `<div class="windlayout">` +
    `<div class="windleft">${compass}<div class="windvalue" style="color:${wc}">${esc(wind)}</div></div>` +
    `<div class="windcards">${cards}</div>` +
    `</div>` +
    `<small>${m ? esc(station) + ' reported wind · 50R runway (true)' : 'No fresh wind observation'}</small>` +
    `</div>`
  );
}
