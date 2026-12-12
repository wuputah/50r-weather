import type { WeatherIconKind } from '~/lib/wxDecode';

const CLOUD_PATH =
  'M14 29H35C39 29 41 25.5 41 22C41 18.5 38 16 34.5 16.5C33 11 28 8 22.5 9.5C18 10.5 15.5 14 15 17C10.5 17 7.5 20 7.5 23.5C7.5 26.8 10.5 29 14 29Z';
const SUN_RAY_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315] as const;

function CloudShape({
  storm = false,
  back = false,
  tx = 0,
  ty = 0,
  scale = 1,
}: {
  storm?: boolean;
  back?: boolean;
  tx?: number;
  ty?: number;
  scale?: number;
}) {
  const fill = back ? '#0f234a' : storm ? '#1b386b' : '#16305e';
  const stroke = back ? '#6887be' : storm ? '#adc8f5' : '#92b3e8';
  const transform = tx || ty || scale !== 1 ? `translate(${tx} ${ty}) scale(${scale})` : undefined;

  return (
    <path
      d={CLOUD_PATH}
      transform={transform}
      fill={fill}
      stroke={stroke}
      strokeWidth="2.1"
      strokeLinejoin="round"
    />
  );
}

function SunOrb({ cx, cy, r, rays = true }: { cx: number; cy: number; r: number; rays?: boolean }) {
  const inner = r + 3;
  const outer = r + 6;
  return (
    <g>
      {rays &&
        SUN_RAY_ANGLES.map((deg) => (
          <line
            key={deg}
            x1={cx}
            y1={cy - inner}
            x2={cx}
            y2={cy - outer}
            stroke="#ffc83b"
            strokeWidth="2.4"
            strokeLinecap="round"
            transform={`rotate(${deg} ${cx} ${cy})`}
          />
        ))}
      <circle cx={cx} cy={cy} r={r} fill="#ffd54f" />
    </g>
  );
}

function MoonCrescent({
  x = 0,
  y = 0,
  scale = 1,
  showStars = false,
}: {
  x?: number;
  y?: number;
  scale?: number;
  showStars?: boolean;
}) {
  const transform = x || y || scale !== 1 ? `translate(${x} ${y}) scale(${scale})` : undefined;
  return (
    <g transform={transform}>
      <path
        d="M24 11A13 13 0 1 0 37 24A9.43 9.43 0 0 1 24 11Z"
        fill="#cfe3fb"
        stroke="#e8f3ff"
        strokeWidth="0.9"
        strokeLinejoin="round"
      />
      {showStars && (
        <>
          <path d="M36 9.5L36.9 12.1L39.5 13L36.9 13.9L36 16.5L35.1 13.9L32.5 13L35.1 12.1Z" fill="#ffd54f" />
          <circle cx="39" cy="20" r="1.3" fill="#b7d5f5" />
        </>
      )}
    </g>
  );
}

export function WeatherIcon({ kind, className }: { kind: WeatherIconKind; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" aria-hidden="true">
      {kind === 'clear-day' && <SunOrb cx={24} cy={24} r={8.2} />}
      {kind === 'clear-night' && <MoonCrescent showStars />}

      {kind === 'mostly-sunny-day' && (
        <>
          <SunOrb cx={18.5} cy={19} r={7.2} />
          <CloudShape tx={13} ty={15} scale={0.65} />
        </>
      )}
      {kind === 'mostly-clear-night' && (
        <>
          <MoonCrescent x={-3} y={-3} scale={0.86} showStars />
          <CloudShape tx={13} ty={16} scale={0.64} />
        </>
      )}

      {kind === 'partly-day' && (
        <>
          <SunOrb cx={31.5} cy={17.5} r={6.6} />
          <CloudShape tx={-1} ty={7} scale={0.88} />
        </>
      )}
      {kind === 'partly-night' && (
        <>
          <MoonCrescent x={14} y={-2} scale={0.72} />
          <CloudShape tx={-1} ty={7} scale={0.88} />
        </>
      )}

      {kind === 'mostly-cloudy-day' && (
        <>
          <SunOrb cx={34} cy={16} r={5.4} rays={false} />
          <CloudShape tx={-1} ty={6} scale={0.94} />
        </>
      )}
      {kind === 'mostly-cloudy-night' && (
        <>
          <MoonCrescent x={18} y={-2} scale={0.62} />
          <CloudShape tx={-1} ty={6} scale={0.94} />
        </>
      )}

      {kind === 'overcast' && (
        <>
          <CloudShape tx={8} ty={-1} scale={0.78} back />
          <CloudShape tx={-1} ty={8} scale={0.94} />
        </>
      )}

      {kind === 'thunderstorm' && (
        <>
          <CloudShape storm />
          <path d="M26 24L20.5 33.5H25.5L22.5 42L31.5 31H26L28.5 24Z" fill="#ffd54f" />
          <path
            d="M14.5 33.5L12.8 39M34.5 33.5L32.8 39"
            stroke="#5ec8ff"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </>
      )}

      {kind === 'tornado' && (
        <g fill="none" strokeLinecap="round">
          <path d="M9 13C15 10.5 33 10.5 39 13" stroke="#9ec0dc" strokeWidth="3.2" />
          <path d="M13 19C18 17 31 17 36 19" stroke="#ffb74d" strokeWidth="3" />
          <path d="M17 25.5C21 24 29 24 32 25.5" stroke="#ff8a65" strokeWidth="2.8" />
          <path d="M20.5 32C23 31 27 31 29 32" stroke="#ff5c66" strokeWidth="2.6" />
          <path d="M23.5 38.5L26 42.5" stroke="#ff5c66" strokeWidth="2.4" />
        </g>
      )}

      {kind === 'squalls' && (
        <g fill="none" strokeWidth="2.6" strokeLinecap="round">
          <path d="M7 17H29C32.5 17 34.5 14.8 34.5 12.5C34.5 10.2 32.5 8.5 30 8.5C28 8.5 26.8 9.8 26.8 11.2" stroke="#7cc4f5" />
          <path d="M6 25H36C39 25 41 27 41 29.5C41 32 39 34 36.5 34C34.5 34 33 32.6 33 31" stroke="#ffd54f" />
          <path d="M10 33H25C27.5 33 29 34.8 29 36.8C29 38.8 27.5 40.3 25.5 40.3" stroke="#9ec0dc" />
        </g>
      )}

      {kind === 'freezing' && (
        <>
          <CloudShape />
          <circle cx="15.5" cy="36" r="2.2" fill="#7ce8ff" />
          <circle cx="24" cy="40" r="2.2" fill="#eef9ff" />
          <circle cx="32.5" cy="35.5" r="2.2" fill="#7ce8ff" />
          <path
            d="M24 31.5V36.5M21.8 32.8L26.2 35.2M26.2 32.8L21.8 35.2"
            stroke="#7ce8ff"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      )}

      {kind === 'snow' && (
        <>
          <CloudShape />
          {[
            [15.5, 36.5],
            [24, 39.5],
            [32.5, 36.5],
          ].map(([cx, cy], idx) => (
            <g key={idx} stroke="#d9f4ff" strokeWidth="1.7" strokeLinecap="round">
              <path d={`M${cx} ${cy - 3}V${cy + 3}`} />
              <path d={`M${cx - 2.6} ${cy - 1.5}L${cx + 2.6} ${cy + 1.5}`} />
              <path d={`M${cx + 2.6} ${cy - 1.5}L${cx - 2.6} ${cy + 1.5}`} />
            </g>
          ))}
        </>
      )}

      {kind === 'rain' && (
        <>
          <CloudShape />
          <g stroke="#5ec8ff" strokeWidth="2.5" strokeLinecap="round">
            <path d="M16.5 33L14 40" />
            <path d="M24.5 33L22 40" />
            <path d="M32.5 33L30 40" />
          </g>
        </>
      )}

      {kind === 'smoke' && (
        <g fill="none" strokeWidth="2.6" strokeLinecap="round">
          <path d="M9 17Q16.5 13 24 17T39 17" stroke="#e5b962" />
          <path d="M8 25Q15.5 21 23 25T38 25" stroke="#c79b49" />
          <path d="M10 33Q17.5 29 25 33T39 33" stroke="#9eb8cf" />
          <circle cx="38.5" cy="12" r="1.4" fill="#ffd54f" stroke="none" />
          <circle cx="11" cy="39" r="1.3" fill="#e5b962" stroke="none" />
        </g>
      )}

      {kind === 'fog' && (
        <g fill="none" strokeWidth="2.8" strokeLinecap="round">
          <path d="M10 15.5H36" stroke="#c8ddf0" />
          <path d="M7 22H40" stroke="#97b5cf" />
          <path d="M11 28.5H38" stroke="#7192ae" />
          <path d="M9 35H34" stroke="#97b5cf" />
        </g>
      )}

      {kind === 'generic' && <CloudShape />}
    </svg>
  );
}

function SolarArrow({ direction, color }: { direction: 'up' | 'down'; color: string }) {
  const tipPath = direction === 'up' ? 'M7.6 5.6L10 3.2L12.4 5.6' : 'M7.6 5.6L10 8L12.4 5.6';
  return (
    <g fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 3.2V8" />
      <path d={tipPath} />
    </g>
  );
}

export function SolarEventIcon({ label, className }: { label: string; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" aria-hidden="true">
      <path d="M2 14.5H18" stroke="#6f8fc2" strokeWidth="1.6" strokeLinecap="round" />

      {label === 'Dawn' && (
        <>
          <path d="M6 14.5A4 4 0 0 1 14 14.5" fill="rgba(246, 184, 107, 0.3)" stroke="#f6b86b" strokeWidth="1.4" />
          <g stroke="#b79cff" strokeWidth="1.5" strokeLinecap="round">
            <path d="M10 5.8V8" />
            <path d="M6.2 7.6L7.5 9.2" />
            <path d="M13.8 7.6L12.5 9.2" />
          </g>
        </>
      )}

      {label === 'Sunrise' && (
        <>
          <path d="M5.5 14.5A4.5 4.5 0 0 1 14.5 14.5Z" fill="#ffd54f" />
          <SolarArrow direction="up" color="#ffd54f" />
        </>
      )}

      {label === 'Sunset' && (
        <>
          <path d="M5.5 14.5A4.5 4.5 0 0 1 14.5 14.5Z" fill="#ff9e43" />
          <SolarArrow direction="down" color="#ff9e43" />
        </>
      )}

      {label === 'Dusk' && (
        <>
          <path d="M6.2 14.5A3.8 3.8 0 0 1 13.8 14.5" fill="rgba(125, 166, 240, 0.22)" stroke="#88a8df" strokeWidth="1.4" />
          <path d="M10.5 3.2A3.8 3.8 0 1 0 14.3 7A2.7 2.7 0 0 1 10.5 3.2Z" fill="#cfe3fb" />
          <circle cx="15.2" cy="4.3" r="1" fill="#ffd54f" />
        </>
      )}
    </svg>
  );
}
