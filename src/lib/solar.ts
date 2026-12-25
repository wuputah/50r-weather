import { FIELD_LAT, FIELD_LON, LOCAL_TIMEZONE } from '~/config/station';
import { localTime } from '~/lib/time';

export interface SolarEvent {
  label: string;
  timeFormatted: string;
  timestampMs: number;
}

export type SolarPhaseTone = 'day' | 'warning' | 'twilight' | 'night';

export interface SolarCountdown {
  phaseLabel: string;
  countdownText: string;
  tone: SolarPhaseTone;
  nextEventLabel: string;
  remainingMs: number;
}

const SUNSET_WARNING_WINDOW_MS = 45 * 60_000;

const dateFmtByZone = new Map<string, Intl.DateTimeFormat>();
const timeFmtByZone = new Map<string, Intl.DateTimeFormat>();

function getDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = dateFmtByZone.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dateFmtByZone.set(timeZone, fmt);
  }
  return fmt;
}

function formatTimeInZone(ts: number, timeZone: string): string {
  if (timeZone === LOCAL_TIMEZONE) return localTime(ts);
  let fmt = timeFmtByZone.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
    });
    timeFmtByZone.set(timeZone, fmt);
  }
  return fmt.format(new Date(ts));
}

export function getSolarTimes(
  nowMs = Date.now(),
  dayOffset = 0,
  latDeg = FIELD_LAT,
  lonDeg = FIELD_LON,
  timeZone = LOCAL_TIMEZONE
): SolarEvent[] {
  const parts = getDateFormatter(timeZone).formatToParts(new Date(nowMs));
  const get = (k: string) => Number(parts.find((p) => p.type === k)?.value || 0);
  const day = Date.UTC(get('year'), get('month') - 1, get('day') + dayOffset);

  const d = new Date(day);
  const n = (day - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 + 1;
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
  const lat = (latDeg * Math.PI) / 180;

  const t = [91.033, 96].flatMap((z) => {
    const cosHa = Math.max(
      -1,
      Math.min(
        1,
        (Math.cos((z * Math.PI) / 180) - Math.sin(lat) * Math.sin(dec)) /
          (Math.cos(lat) * Math.cos(dec))
      )
    );
    const ha = (Math.acos(cosHa) * 180) / Math.PI;
    return [
      day + (720 - 4 * (lonDeg + ha) - eq) * 60000,
      day + (720 - 4 * (lonDeg - ha) - eq) * 60000,
    ];
  });

  const events: Array<[string, number]> = [
    ['Dawn', t[2]],
    ['Sunrise', t[0]],
    ['Sunset', t[1]],
    ['Dusk', t[3]],
  ];

  return events.map(([label, ts]) => ({
    label,
    timestampMs: ts,
    timeFormatted: formatTimeInZone(ts, timeZone),
  }));
}

function formatCountdown(diffMs: number): string {
  const totalMin = Math.max(1, Math.ceil(diffMs / 60_000));
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours <= 0) return `${mins}m`;
  return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`;
}

function buildSolarCountdown(
  phaseLabel: string,
  eventLabel: string,
  targetMs: number,
  nowMs: number,
  tone: SolarPhaseTone
): SolarCountdown {
  const remainingMs = Math.max(0, targetMs - nowMs);
  return {
    phaseLabel,
    nextEventLabel: eventLabel,
    remainingMs,
    tone,
    countdownText: `${eventLabel} in ${formatCountdown(remainingMs)}`,
  };
}

export function getSolarCountdown(
  nowMs = Date.now(),
  latDeg = FIELD_LAT,
  lonDeg = FIELD_LON,
  timeZone = LOCAL_TIMEZONE
): SolarCountdown {
  const [dawn, sunrise, sunset, dusk] = getSolarTimes(nowMs, 0, latDeg, lonDeg, timeZone);

  if (nowMs < dawn.timestampMs) {
    return buildSolarCountdown('NIGHT', dawn.label, dawn.timestampMs, nowMs, 'night');
  }
  if (nowMs < sunrise.timestampMs) {
    return buildSolarCountdown('TWILIGHT', sunrise.label, sunrise.timestampMs, nowMs, 'twilight');
  }
  if (nowMs < sunset.timestampMs) {
    const tone: SolarPhaseTone =
      sunset.timestampMs - nowMs <= SUNSET_WARNING_WINDOW_MS ? 'warning' : 'day';
    return buildSolarCountdown('DAYLIGHT', sunset.label, sunset.timestampMs, nowMs, tone);
  }
  if (nowMs < dusk.timestampMs) {
    return buildSolarCountdown('TWILIGHT', dusk.label, dusk.timestampMs, nowMs, 'warning');
  }

  const [tomorrowDawn] = getSolarTimes(nowMs, 1, latDeg, lonDeg, timeZone);
  return buildSolarCountdown('NIGHT', tomorrowDawn.label, tomorrowDawn.timestampMs, nowMs, 'night');
}

export function isSolarNight(
  nowMs = Date.now(),
  latDeg = FIELD_LAT,
  lonDeg = FIELD_LON,
  timeZone = LOCAL_TIMEZONE
): boolean {
  const [, sunrise, sunset] = getSolarTimes(nowMs, 0, latDeg, lonDeg, timeZone);
  return nowMs < sunrise.timestampMs || nowMs >= sunset.timestampMs;
}
