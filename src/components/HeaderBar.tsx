import { FIELD_TITLE } from '~/config/station';
import { formatHeaderClock } from '~/lib/time';

interface HeaderBarProps {
  clockNowMs: number;
  onRefreshSweep: () => void;
  onSleepScreen: () => void;
}

export function HeaderBar({ clockNowMs, onRefreshSweep, onSleepScreen }: HeaderBarProps) {
  return (
    <header>
      <b>{FIELD_TITLE}</b>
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
      <span id="clock">{formatHeaderClock(clockNowMs)}</span>
    </header>
  );
}
