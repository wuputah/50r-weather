import type { WeatherIconKind } from '~/lib/wxDecode';

const CLOUD_PATH =
  'M14 29H35C39 29 41 25.5 41 22C41 18.5 38 16 34.5 16.5C33 11 28 8 22.5 9.5C18 10.5 15.5 14 15 17C10.5 17 7.5 20 7.5 23.5C7.5 26.8 10.5 29 14 29Z';

function CloudShape({ storm = false }: { storm?: boolean }) {
  return (
    <path
      d={CLOUD_PATH}
      fill={storm ? '#22384e' : '#1b344d'}
      stroke={storm ? '#adc9e3' : '#94b5d1'}
      strokeWidth="2.1"
      strokeLinejoin="round"
    />
  );
}

export function WeatherIcon({ kind, className }: { kind: WeatherIconKind; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" aria-hidden="true">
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
