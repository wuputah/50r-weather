import { LOCAL_TIMEZONE } from '~/config/station';
import type { WeatherCache } from '~/types/weather';

const tzFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: LOCAL_TIMEZONE,
  timeZoneName: 'short',
});

const localTimeFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: LOCAL_TIMEZONE,
  hour: 'numeric',
  minute: '2-digit',
});

const headerClockFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: LOCAL_TIMEZONE,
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

export function tzAbbr(t: number | Date = Date.now()): 'CST' | 'CDT' {
  const name =
    tzFmt.formatToParts(t instanceof Date ? t : new Date(t)).find((p) => p.type === 'timeZoneName')?.value || '';
  if (name === 'CST' || name === 'CDT') return name;
  return name.includes('-5') ? 'CDT' : 'CST';
}

export function localTime(t: number | Date): string {
  return localTimeFmt.format(t instanceof Date ? t : new Date(t));
}

export function formatHeaderClockParts(nowMs: number): { local: string; zulu: string } {
  const now = new Date(nowMs);
  return {
    local: `${headerClockFmt.format(now)} ${tzAbbr(now)}`,
    zulu: `${now.toISOString().slice(11, 16).replace(':', '')}Z`,
  };
}

export function formatHeaderClock(nowMs: number): string {
  const { local, zulu } = formatHeaderClockParts(nowMs);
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
