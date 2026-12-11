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

export const tile = (k, v, s = '') => {
  const lines = (Array.isArray(s) ? s : [s]).filter(Boolean);
  return (
    `<div class="tile"><h2>${k}</h2><div class="value">${esc(v)}</div>` +
    lines.map((line) => `<small>${esc(line)}</small>`).join('') +
    `</div>`
  );
};

const tzFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  timeZoneName: 'short',
});

export function tzAbbr(t = Date.now()) {
  const name = tzFmt.formatToParts(new Date(t)).find((p) => p.type === 'timeZoneName')?.value || '';
  if (name === 'CST' || name === 'CDT') return name;
  return name.includes('-5') ? 'CDT' : 'CST';
}

export const local = (t) =>
  new Date(t).toLocaleTimeString('en-US', {
    timeZone: 'America/Chicago',
    hour: 'numeric',
    minute: '2-digit',
  });

export function fresh(data, k, seconds) {
  return Date.now() / 1000 - (data[k]?.fetched || 0) < seconds ? data[k].data : null;
}
