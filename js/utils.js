export const $ = (id) => document.getElementById(id);

export const esc = (s) =>
  String(s ?? '—').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));

export const num = (x) => typeof x === 'number' && Number.isFinite(x);

export const fmt = (x, u = '') => (num(x) ? Math.round(x) + u : '—');

export const tile = (k, v, s = '') =>
  `<div class="tile"><h2>${k}</h2><div class="value">${esc(v)}</div><small>${esc(s)}</small></div>`;

export const local = (t) =>
  new Date(t).toLocaleTimeString('en-US', {
    timeZone: 'America/Chicago',
    hour: 'numeric',
    minute: '2-digit',
  });

export function fresh(data, k, seconds) {
  return Date.now() / 1000 - (data[k]?.fetched || 0) < seconds ? data[k].data : null;
}
