import { esc, fmt, fresh, local, num, tile, tzAbbr } from './utils.js';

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
    const noCeiling = num(c) && c < 0;
    const cf = num(c) && c >= 0 ? c / 0.3048 : null;
    const vs = num(v) ? v / 1609.344 : null;
    const windKt = num(w) ? Math.round(w * 0.539957) : null;
    const gustKt = num(gust) ? Math.round(gust * 0.539957) : null;
    const showGust = windKt !== null && gustKt !== null && gustKt - windKt >= 5;
    const windDir = num(dir) ? String(Math.round(dir) || 360).padStart(3, '0') + '°' : '—';
    const windSpeed = windKt !== null ? `${windKt}${showGust ? 'G' + gustKt : ''}` : '—';
    const cat = (x, limits) =>
      !num(x) ? '' : x < limits[0] ? 'lifr' : x < limits[1] ? 'ifr' : x <= limits[2] ? 'mvfr' : 'vfr';
    const cc = noCeiling ? 'vfr' : cat(cf, [500, 1000, 3000]) || null;
    const vc = cat(vs, [1, 3, 5]) || null;
    const rank = ['vfr', 'mvfr', 'ifr', 'lifr'];
    const fc = cc && vc ? rank[Math.max(rank.indexOf(cc), rank.indexOf(vc))] : null;

    return (
      `<tr>` +
      `<td>${local(t)}</td>` +
      `<td class="${cc || ''}">${noCeiling ? 'None' : num(cf) ? Math.round(cf / 100) * 100 + ' ft' : '—'}</td>` +
      `<td class="${vc || ''}">${num(vs) ? vs.toFixed(1) : '—'}</td>` +
      `<td>${windDir}</td>` +
      `<td>${windSpeed}</td>` +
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

  const baseHour = Math.ceil(Date.now() / 3600000) * 3600000;
  const zoneLabel = [...new Set(Array.from({ length: 6 }, (_, i) => tzAbbr(baseHour + i * 3600000)))].join('/');

  return (
    '<table class="forecast">' +
    [zoneLabel, 'Ceiling AGL', 'Visibility SM', 'Wind dir (true)', 'Wind speed (kt)', 'Precip %', 'Thunder %', 'Temp °C', 'Category']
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

const CEILING_COVERS = ['BKN', 'OVC', 'OVX', 'VV'];
const CLEAR_COVERS = ['CLR', 'SKC', 'NSC', 'NCD', 'CAVOK'];

function parseClouds(m) {
  if (!m) return { layers: [], ceiling: null, clear: null, status: 'Observation unavailable' };

  let layers = (m.clouds || [])
    .filter((x) => x.cover && num(x.base))
    .map((x) => ({ cover: x.cover, base: x.base, type: x.type || '' }));

  const raw = (m.rawOb || '').split(/\bRMK\b/)[0];
  if (!layers.length && raw) {
    layers = [...raw.matchAll(/\b(FEW|SCT|BKN|OVC|OVX|VV)(\d{3})(CB|TCU)?\b/g)].map((match) => ({
      cover: match[1],
      base: +match[2] * 100,
      type: match[3] || '',
    }));
  }

  layers.sort((a, b) => a.base - b.base);
  const ceiling = layers.find((x) => CEILING_COVERS.includes(x.cover)) || null;
  if (layers.length) {
    return { layers, ceiling, clear: null, status: ceiling ? '' : 'No ceiling' };
  }

  const clearCloud = (m.clouds || []).find((x) => CLEAR_COVERS.includes(x.cover))?.cover;
  const clearRaw = raw.match(/\b(CLR|SKC|NSC|NCD|CAVOK)\b/)?.[1];
  const clear = clearCloud || clearRaw || null;
  if (clear) {
    return { layers: [], ceiling: null, clear, status: 'No ceiling' };
  }

  return { layers: [], ceiling: null, clear: null, status: 'Clouds unavailable' };
}

export function cloudsTile(m) {
  const { layers, ceiling, clear, status } = parseClouds(m);
  if (!layers.length) {
    return tile('Clouds', clear || '—', status);
  }

  const rows = layers
    .map((layer) => {
      const isCeiling = layer === ceiling;
      const baseText = layer.base.toLocaleString() + "' AGL" + (layer.type ? ' ' + layer.type : '');
      if (isCeiling) {
        return (
          `<div class="cloudlayer ceiling">` +
          `<div class="cloudhead">` +
          `<span class="cloudcover">${esc(layer.cover)}</span>` +
          `<span class="cloudtag">Ceiling</span>` +
          `</div>` +
          `<div class="cloudbase">${esc(baseText)}</div>` +
          `</div>`
        );
      }
      return (
        `<div class="cloudlayer">` +
        `<span class="cloudcover">${esc(layer.cover)}</span>` +
        `<span class="cloudbase">${esc(baseText)}</span>` +
        `</div>`
      );
    })
    .join('');

  return (
    `<div class="tile cloudtile">` +
    `<h2>Clouds</h2>` +
    `<div class="cloudlist">${rows}</div>` +
    `${ceiling ? '' : '<small>No ceiling</small>'}` +
    `</div>`
  );
}

const WX_DESC = {
  MI: 'shallow',
  PR: 'partial',
  BC: 'patches of',
  DR: 'low drifting',
  BL: 'blowing',
  FZ: 'freezing',
};

const WX_PHENOM = {
  DZ: 'drizzle',
  RA: 'rain',
  SN: 'snow',
  SG: 'snow grains',
  IC: 'ice crystals',
  PL: 'ice pellets',
  GR: 'hail',
  GS: 'small hail',
  UP: 'unknown precipitation',
  BR: 'mist',
  FG: 'fog',
  FU: 'smoke',
  VA: 'volcanic ash',
  DU: 'dust',
  SA: 'sand',
  HZ: 'haze',
  PY: 'spray',
  PO: 'dust whirls',
  SQ: 'squalls',
  FC: 'funnel cloud',
  SS: 'sandstorm',
  DS: 'duststorm',
};

function decodeWxToken(token) {
  let rest = token.trim().toUpperCase();
  if (!rest || rest === 'NSW') return '';
  if (rest === '+FC') return 'tornado / waterspout';

  let intensity = '';
  let vicinity = false;
  if (rest.startsWith('VC')) {
    vicinity = true;
    rest = rest.slice(2);
  } else if (rest.startsWith('-')) {
    intensity = 'light';
    rest = rest.slice(1);
  } else if (rest.startsWith('+')) {
    intensity = 'heavy';
    rest = rest.slice(1);
  }

  let hasTS = false;
  let hasSH = false;
  const descriptors = [];
  while (rest.length >= 2) {
    const code = rest.slice(0, 2);
    if (code === 'TS') hasTS = true;
    else if (code === 'SH') hasSH = true;
    else if (WX_DESC[code]) descriptors.push(WX_DESC[code]);
    else break;
    rest = rest.slice(2);
  }

  const phenoms = [];
  while (rest.length >= 2) {
    const code = rest.slice(0, 2);
    if (!WX_PHENOM[code]) return token;
    phenoms.push(WX_PHENOM[code]);
    rest = rest.slice(2);
  }
  if (rest.length) return token;

  const precip = phenoms.join(' and ');
  const parts = [];
  if (hasTS) {
    parts.push('thunderstorm');
    if (precip) {
      const noun = [intensity, ...descriptors, precip].filter(Boolean).join(' ');
      parts.push('with ' + noun + (hasSH ? ' showers' : ''));
    } else if (intensity) {
      parts.unshift(intensity);
    }
  } else if (hasSH) {
    parts.push([intensity, ...descriptors, precip, 'showers'].filter(Boolean).join(' '));
  } else {
    if (!phenoms.length && !descriptors.length) return token;
    parts.push([intensity, ...descriptors, precip].filter(Boolean).join(' '));
  }

  let text = parts.join(' ');
  if (vicinity) text += ' in vicinity';
  return text;
}

export function decodeWeather(wx) {
  if (!wx || typeof wx !== 'string') return '';
  const items = wx.trim().split(/\s+/).map(decodeWxToken).filter(Boolean);
  if (!items.length) return '';
  const text = items.join(', ');
  return text[0].toUpperCase() + text.slice(1);
}

export function weatherTile(m) {
  const wx = typeof m?.wxString === 'string' ? m.wxString.trim() : '';
  if (!wx || wx.toUpperCase() === 'NSW') return '';
  const desc = decodeWeather(wx);
  return (
    `<div class="tile weathertile">` +
    `<h2>Weather</h2>` +
    `<div class="wxtext">${esc(desc || wx)}</div>` +
    `${desc && desc.toLowerCase() !== wx.toLowerCase() ? `<small>${esc(wx)}</small>` : ''}` +
    `</div>`
  );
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
  const { ceiling, clear, layers } = parseClouds(m);
  const base = ceiling ? ceiling.base : clear || layers.length ? Infinity : null;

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
  const seen = new Set();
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
      const kind = k === 'airmet' ? 'G-AIRMET' : 'SIGMET';
      const detail =
        (label.replace(/\bICE MOD\b/i, 'Moderate icing').replace(/\bTURB MOD\b/i, 'Moderate turbulence') ||
          'Advisory') +
        (level ? ' · Levels ' + level : '') +
        ' · ' +
        local(start * 1000) +
        ' ' +
        tzAbbr(start * 1000);
      const key = `${kind} · ${detail}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(
          (kind === 'SIGMET' ? '<span class="sigmet">SIGMET</span>' : esc(kind)) +
            ' · ' +
            esc(detail)
        );
      }
    }
  }

  const msg = out.join(' • ');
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

export const FIELD_ELEV_FT = 532;

export function densityAltitude(m) {
  if (!num(m?.altim) || !num(m?.temp) || m.altim < 850 || m.altim > 1100 || m.temp < -80 || m.temp > 60) {
    return null;
  }
  const pressureAlt = FIELD_ELEV_FT + 145442.16 * (1 - Math.pow(m.altim / 1013.25, 0.190263));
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

/** Estimate lifted condensation altitude (ft MSL) from temp/dewpoint spread at 2.5°C/1,000 ft. */
export function condensationAltitude(m) {
  if (!num(m?.temp) || !num(m?.dewp) || m.temp < -80 || m.temp > 60 || m.dewp < -80 || m.dewp > 60) {
    return null;
  }
  const spread = Math.max(0, m.temp - m.dewp);
  if (spread === 0) return FIELD_ELEV_FT;
  return Math.round((FIELD_ELEV_FT + (spread / 2.5) * 1000) / 100) * 100;
}

/** Estimate freezing altitude (ft MSL) from surface temperature at 2°C/1,000 ft. */
export function freezingAltitude(m) {
  if (!num(m?.temp) || m.temp < -80 || m.temp > 60) {
    return null;
  }
  if (m.temp <= 0) return FIELD_ELEV_FT;
  return Math.round((FIELD_ELEV_FT + (m.temp / 2) * 1000) / 100) * 100;
}

export function windColor(n) {
  return !num(n) ? '#aab5bf' : n <= 10 ? '#00c853' : n < 20 ? '#ffd740' : '#ff4545';
}

export function windPanel(m, wind) {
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

  const calm = m?.wspd === 0;
  const vrb = !calm && m?.wdir === 'VRB';

  const cards = [182, 2]
    .map((h, i) => {
      const rwy = i ? 36 : 18;
      const label = `RWY ${rwy}`;
      if (calm || vrb) {
        const pref = rwy === 18 ? ' · <span class="favored">PREFERRED</span>' : '';
        return `<div class="windcard"><b>${label}${pref}</b><strong>${calm ? 'CALM' : 'VARIABLE'}</strong></div>`;
      }
      if (!num(m?.wdir) || !num(m?.wspd)) {
        return `<div class="windcard"><b>${label}</b><strong>UNAVAILABLE</strong></div>`;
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
    `<h2>Wind</h2>` +
    `<div class="windlayout">` +
    `<div class="windleft">${compass}<div class="windvalue" style="color:${wc}">${esc(wind)}</div></div>` +
    `<div class="windcards">${cards}${calm || vrb ? '<small class="windnote">18 is preferred in calm winds.<br>Check for traffic in the pattern.</small>' : ''}</div>` +
    `</div>` +
    `${m ? '' : '<small>No fresh wind observation</small>'}` +
    `</div>`
  );
}
