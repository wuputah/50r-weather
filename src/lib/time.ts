import { LOCAL_TIMEZONE } from '~/config/station';
import type { WeatherCache } from '~/types/weather';

const tzFmtCache = new Map<string, Intl.DateTimeFormat>();
const localTimeFmtCache = new Map<string, Intl.DateTimeFormat>();
const headerClockFmtCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  timeZone: string,
  options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  const existing = cache.get(timeZone);
  if (existing) return existing;
  try {
    const fmt = new Intl.DateTimeFormat('en-US', { ...options, timeZone });
    cache.set(timeZone, fmt);
    return fmt;
  } catch {
    const fallback = cache.get(LOCAL_TIMEZONE) ?? new Intl.DateTimeFormat('en-US', { ...options, timeZone: LOCAL_TIMEZONE });
    cache.set(LOCAL_TIMEZONE, fallback);
    return fallback;
  }
}

const tzFmt = getFormatter(tzFmtCache, LOCAL_TIMEZONE, { timeZoneName: 'short' });
const localTimeFmt = getFormatter(localTimeFmtCache, LOCAL_TIMEZONE, {
  hour: 'numeric',
  minute: '2-digit',
});
const headerClockFmt = getFormatter(headerClockFmtCache, LOCAL_TIMEZONE, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

const localHourFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: LOCAL_TIMEZONE,
  hour: 'numeric',
  hour12: false,
});

export function num(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

export function fmt(x: unknown, unit = ''): string {
  return num(x) ? `${Math.round(x)}${unit}` : '—';
}

export function tzAbbr(t: number | Date = Date.now(), timeZone = LOCAL_TIMEZONE): string {
  const formatter =
    timeZone === LOCAL_TIMEZONE
      ? tzFmt
      : getFormatter(tzFmtCache, timeZone, { timeZoneName: 'short' });
  const name =
    formatter.formatToParts(t instanceof Date ? t : new Date(t)).find((p) => p.type === 'timeZoneName')?.value || '';
  if (name) return name;
  return 'CST';
}

export function localTime(t: number | Date, timeZone = LOCAL_TIMEZONE): string {
  const formatter =
    timeZone === LOCAL_TIMEZONE
      ? localTimeFmt
      : getFormatter(localTimeFmtCache, timeZone, { hour: 'numeric', minute: '2-digit' });
  return formatter.format(t instanceof Date ? t : new Date(t));
}

export function formatHeaderClockParts(
  nowMs: number,
  timeZone = LOCAL_TIMEZONE
): { local: string; zulu: string } {
  const now = new Date(nowMs);
  const formatter =
    timeZone === LOCAL_TIMEZONE
      ? headerClockFmt
      : getFormatter(headerClockFmtCache, timeZone, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        });
  return {
    local: `${formatter.format(now)} ${tzAbbr(now, timeZone)}`,
    zulu: `${now.toISOString().slice(11, 16).replace(':', '')}Z`,
  };
}

export function formatHeaderClock(nowMs: number, timeZone = LOCAL_TIMEZONE): string {
  const { local, zulu } = formatHeaderClockParts(nowMs, timeZone);
  return `${local} · ${zulu}`;
}

export function localHour(nowMs = Date.now()): number {
  const h = Number(localHourFmt.format(new Date(nowMs)));
  return h === 24 ? 0 : h;
}

export function fresh<K extends keyof WeatherCache>(
  data: WeatherCache,
  key: K,
  seconds: number,
  nowMs = Date.now()
): NonNullable<WeatherCache[K]>['data'] | null {
  const entry = data[key];
  if (!entry || entry.data === undefined) return null;
  return nowMs / 1000 - (entry.fetched || 0) < seconds ? entry.data : null;
}
