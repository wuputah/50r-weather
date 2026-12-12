import clubLogoUrl from '~/assets/club-logo.png?url';
import { FIELD_ELEV_FT, FIELD_ID, FIELD_NAME } from '~/config/station';
import { formatHeaderClockParts } from '~/lib/time';

interface HeaderBarProps {
  clockNowMs: number;
  onRefreshSweep: () => void;
  onSleepScreen: () => void;
}

export function HeaderBrand() {
  return (
    <div className="header-brand">
      <img
        className="header-logo"
        src={clubLogoUrl}
        alt="Lockhart Flying Club logo"
        width={100}
        height={100}
      />
      <span className="header-field">{FIELD_ID}</span>
      <b className="header-name">{FIELD_NAME}</b>
      <span className="header-elev">{FIELD_ELEV_FT}&apos; MSL</span>
    </div>
  );
}

export function HeaderBar({ clockNowMs, onRefreshSweep, onSleepScreen }: HeaderBarProps) {
  const { local, zulu } = formatHeaderClockParts(clockNowMs);

  return (
    <header>
      <HeaderBrand />
      <div id="controls">
        <button
          id="sweepBtn"
          type="button"
          title="Run LCD screen refresh sweep (Shift+R)"
          onClick={(e) => {
            e.stopPropagation();
            onRefreshSweep();
          }}
        >
          Screen Refresh
        </button>
        <button
          id="sleepBtn"
          type="button"
          title="Blank display until clicked or key pressed"
          onClick={(e) => {
            e.stopPropagation();
            onSleepScreen();
          }}
        >
          Sleep Screen
        </button>
      </div>
      <span id="clock">
        <span className="clock-local">{local}</span>
        <span className="clock-zulu">{zulu}</span>
      </span>
    </header>
  );
}
