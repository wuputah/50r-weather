import { useCallback, useEffect, useRef, useState } from 'react';
import { BURN_IN_CONFIG } from '~/config/station';
import { localHour } from '~/lib/time';

const SLEEP_SESSION_KEY = 'lfcWasSleeping';

function readSleepSession(): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(SLEEP_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSleepSession(sleeping: boolean): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (sleeping) {
      sessionStorage.setItem(SLEEP_SESSION_KEY, '1');
    } else {
      sessionStorage.removeItem(SLEEP_SESSION_KEY);
    }
  } catch {
    // Ignore storage access errors
  }
}

const shiftRadius = BURN_IN_CONFIG.pixelShiftMaxPx;

const PIXEL_SHIFT_STEPS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0.5, -0.35],
  [1, -0.65],
  [1, 0],
  [1, 0.65],
  [0.5, 1],
  [0, 1],
  [-0.5, 1],
  [-1, 0.65],
  [-1, 0],
  [-1, -0.65],
  [-0.5, -1],
  [0, -1],
  [0.5, -1],
].map(([x, y]) => [Math.round(x * shiftRadius), Math.round(y * shiftRadius)] as const);

function inQuietHours(): boolean {
  const start: number = BURN_IN_CONFIG.sleepStartHour;
  const end: number = BURN_IN_CONFIG.sleepEndHour;
  if (start === end) return false;
  const h = localHour();
  return start > end ? h >= start || h < end : h >= start && h < end;
}

export function useBurnIn() {
  const [shiftIndex, setShiftIndex] = useState(0);
  const [sweepActive, setSweepActive] = useState(false);
  const [sweepKey, setSweepKey] = useState(0);
  const [sleepActive, setSleepActive] = useState(false);

  const lastInteractionRef = useRef(0);
  const sweepActiveRef = useRef(false);
  const sleepActiveRef = useRef(false);
  const manualSleepRef = useRef(false);
  const wakeUntilRef = useRef(0);
  const sweepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextSweepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopScreenSweep = useCallback(() => {
    if (sweepTimerRef.current) {
      clearTimeout(sweepTimerRef.current);
      sweepTimerRef.current = null;
    }
    sweepActiveRef.current = false;
    setSweepActive(false);
  }, []);

  const scheduleNextSweep = useCallback(
    (delayMs = BURN_IN_CONFIG.sweepIntervalMs) => {
      if (nextSweepTimerRef.current) clearTimeout(nextSweepTimerRef.current);
      nextSweepTimerRef.current = setTimeout(() => {
        if (sleepActiveRef.current) {
          scheduleNextSweep(BURN_IN_CONFIG.sweepIntervalMs);
          return;
        }
        if (Date.now() - lastInteractionRef.current < BURN_IN_CONFIG.sweepIdleGraceMs) {
          scheduleNextSweep(BURN_IN_CONFIG.sweepIdleGraceMs);
          return;
        }
        runScreenSweepRef.current(false);
      }, delayMs);
    },
    []
  );

  const updateSleepState = useCallback(() => {
    const shouldSleep = manualSleepRef.current || (inQuietHours() && Date.now() >= wakeUntilRef.current);
    if (shouldSleep === sleepActiveRef.current) return;
    sleepActiveRef.current = shouldSleep;
    setSleepActive(shouldSleep);
    writeSleepSession(shouldSleep);
    if (shouldSleep) {
      stopScreenSweep();
    }
  }, [stopScreenSweep]);

  const wakeDisplay = useCallback(() => {
    manualSleepRef.current = false;
    writeSleepSession(false);
    if (inQuietHours()) {
      wakeUntilRef.current = Date.now() + BURN_IN_CONFIG.wakeSnoozeMs;
    }
    updateSleepState();
  }, [updateSleepState]);

  const runScreenSweep = useCallback(
    (manual = false) => {
      if (sleepActiveRef.current && !manual) return;
      if (sleepActiveRef.current && manual) wakeDisplay();
      stopScreenSweep();
      sweepActiveRef.current = true;
      setSweepKey((k) => k + 1);
      setSweepActive(true);
      sweepTimerRef.current = setTimeout(() => {
        stopScreenSweep();
        scheduleNextSweep(BURN_IN_CONFIG.sweepIntervalMs);
      }, BURN_IN_CONFIG.sweepDurationMs);
    },
    [scheduleNextSweep, stopScreenSweep, wakeDisplay]
  );

  const runScreenSweepRef = useRef(runScreenSweep);
  runScreenSweepRef.current = runScreenSweep;

  const triggerManualSleep = useCallback(() => {
    manualSleepRef.current = true;
    updateSleepState();
  }, [updateSleepState]);

  const handleSweepPointerDown = useCallback(() => {
    lastInteractionRef.current = Date.now();
    stopScreenSweep();
    scheduleNextSweep(BURN_IN_CONFIG.sweepIntervalMs);
  }, [scheduleNextSweep, stopScreenSweep]);

  const handleSleepPointerDown = useCallback(() => {
    lastInteractionRef.current = Date.now();
    wakeDisplay();
  }, [wakeDisplay]);

  useEffect(() => {
    document.body.style.padding = `${shiftRadius}px`;

    const onPointer = () => {
      lastInteractionRef.current = Date.now();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      lastInteractionRef.current = Date.now();
      if (sleepActiveRef.current) {
        wakeDisplay();
        return;
      }
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        runScreenSweepRef.current(true);
        return;
      }
      if (sweepActiveRef.current) {
        stopScreenSweep();
        scheduleNextSweep(BURN_IN_CONFIG.sweepIntervalMs);
      }
    };

    document.addEventListener('pointermove', onPointer);
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKeyDown);

    const shiftInterval = setInterval(() => {
      if (!sleepActiveRef.current && shiftRadius > 0) {
        setShiftIndex((prev) => (prev + 1) % PIXEL_SHIFT_STEPS.length);
      }
    }, BURN_IN_CONFIG.pixelShiftIntervalMs);

    const sleepInterval = setInterval(updateSleepState, 15_000);
    if (inQuietHours() && !readSleepSession()) {
      wakeUntilRef.current = Date.now() + BURN_IN_CONFIG.wakeSnoozeMs;
    }
    updateSleepState();
    scheduleNextSweep(BURN_IN_CONFIG.sweepIntervalMs);

    return () => {
      document.removeEventListener('pointermove', onPointer);
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKeyDown);
      clearInterval(shiftInterval);
      clearInterval(sleepInterval);
      if (sweepTimerRef.current) clearTimeout(sweepTimerRef.current);
      if (nextSweepTimerRef.current) clearTimeout(nextSweepTimerRef.current);
    };
  }, [scheduleNextSweep, stopScreenSweep, updateSleepState, wakeDisplay]);

  const [shiftX, shiftY] = PIXEL_SHIFT_STEPS[shiftIndex];

  return {
    shiftX,
    shiftY,
    sweepActive,
    sweepKey,
    sweepDurationSeconds: BURN_IN_CONFIG.sweepDurationMs / 1000,
    sleepActive,
    triggerManualSweep: () => runScreenSweep(true),
    triggerManualSleep,
    handleSweepPointerDown,
    handleSleepPointerDown,
  };
}
