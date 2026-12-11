import { FIELD_LAT, FIELD_LON, LOCAL_TIMEZONE } from '~/config/station';
import { localTime } from '~/lib/time';

export interface SolarEvent {
  label: string;
  timeFormatted: string;
  timestampMs: number;
}

const chicagoDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: LOCAL_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function getSolarTimes(nowMs = Date.now()): SolarEvent[] {
  const parts = chicagoDateFmt.formatToParts(new Date(nowMs));
  const get = (k: string) => Number(parts.find((p) => p.type === k)?.value || 0);
  const day = Date.UTC(get('year'), get('month') - 1, get('day'));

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
  const lat = (FIELD_LAT * Math.PI) / 180;

  const t = [91.033, 96].flatMap((z) => {
    const ha =
      (Math.acos(
        (Math.cos((z * Math.PI) / 180) - Math.sin(lat) * Math.sin(dec)) / (Math.cos(lat) * Math.cos(dec))
      ) *
        180) /
      Math.PI;
    return [
      day + (720 - 4 * (FIELD_LON + ha) - eq) * 60000,
      day + (720 - 4 * (FIELD_LON - ha) - eq) * 60000,
    ];
  });

  const events: Array<[string, number]> = [
    ['Civil dawn', t[2]],
    ['Sunrise', t[0]],
    ['Sunset', t[1]],
    ['Civil dusk', t[3]],
  ];

  return events.map(([label, ts]) => ({
    label,
    timestampMs: ts,
    timeFormatted: localTime(ts),
  }));
}
