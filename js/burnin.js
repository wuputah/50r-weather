import { $ } from './utils.js';

// Burn-in & LCD image-retention protection
export const BURN_IN_CONFIG = {
  pixelShiftMaxPx: 6,
  pixelShiftIntervalMs: 2 * 60 * 1000, // shift layout every 2 minutes
  sweepIntervalMs: 30 * 60 * 1000, // run refresh sweep every 30 minutes
  sweepDurationMs: 12 * 1000, // 12-second smooth color/luma sweep
  sweepIdleGraceMs: 2 * 60 * 1000, // defer auto-sweep if recently interacted
  sleepStartHour: 22, // 10:00 PM local time (America/Chicago)
  sleepEndHour: 7, // 7:00 AM local time (America/Chicago)
  wakeSnoozeMs: 15 * 60 * 1000, // wake for 15 min if touched overnight
};

let lastInteraction = 0;
let shiftIndex = 0;
let sweepActive = false;
let sweepTimer = null;
let nextSweepTimer = null;
let sleepActive = false;
let manualSleep = false;
let wakeUntil = 0;

const shiftRadius = BURN_IN_CONFIG.pixelShiftMaxPx;
const PIXEL_SHIFT_STEPS = [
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
].map(([x, y]) => [Math.round(x * shiftRadius), Math.round(y * shiftRadius)]);

function stepPixelShift() {
  if (sleepActive || shiftRadius <= 0) return;
  shiftIndex = (shiftIndex + 1) % PIXEL_SHIFT_STEPS.length;
  const [x, y] = PIXEL_SHIFT_STEPS[shiftIndex];
  const stage = $('stage');
  if (stage) {
    stage.style.setProperty('--shift-x', x + 'px');
    stage.style.setProperty('--shift-y', y + 'px');
  }
}

function localHour() {
  const h = Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      hour: 'numeric',
      hour12: false,
    }).format(new Date())
  );
  return h === 24 ? 0 : h;
}

function inQuietHours() {
  const { sleepStartHour: start, sleepEndHour: end } = BURN_IN_CONFIG;
  if (start === end) return false;
  const h = localHour();
  return start > end ? h >= start || h < end : h >= start && h < end;
}

function stopScreenSweep() {
  if (sweepTimer) {
    clearTimeout(sweepTimer);
    sweepTimer = null;
  }
  sweepActive = false;
  $('burnin-sweep')?.classList.remove('active');
}

function scheduleNextSweep(delayMs = BURN_IN_CONFIG.sweepIntervalMs) {
  if (nextSweepTimer) clearTimeout(nextSweepTimer);
  nextSweepTimer = setTimeout(() => {
    if (sleepActive) {
      scheduleNextSweep(BURN_IN_CONFIG.sweepIntervalMs);
      return;
    }
    if (Date.now() - lastInteraction < BURN_IN_CONFIG.sweepIdleGraceMs) {
      scheduleNextSweep(BURN_IN_CONFIG.sweepIdleGraceMs);
      return;
    }
    runScreenSweep(false);
  }, delayMs);
}

export function runScreenSweep(manual = false) {
  if (sleepActive && !manual) return;
  if (sleepActive && manual) wakeDisplay();
  const el = $('burnin-sweep');
  if (!el) return;
  stopScreenSweep();
  el.style.setProperty('--sweep-duration', BURN_IN_CONFIG.sweepDurationMs / 1000 + 's');
  void el.offsetWidth;
  sweepActive = true;
  el.classList.add('active');
  sweepTimer = setTimeout(() => {
    stopScreenSweep();
    scheduleNextSweep(BURN_IN_CONFIG.sweepIntervalMs);
  }, BURN_IN_CONFIG.sweepDurationMs);
}

function updateSleepState() {
  const shouldSleep = manualSleep || (inQuietHours() && Date.now() >= wakeUntil);
  if (shouldSleep === sleepActive) return;
  sleepActive = shouldSleep;
  const el = $('burnin-sleep');
  if (sleepActive) {
    stopScreenSweep();
    el?.classList.add('active');
  } else {
    el?.classList.remove('active');
  }
}

export function wakeDisplay() {
  manualSleep = false;
  if (inQuietHours()) {
    wakeUntil = Date.now() + BURN_IN_CONFIG.wakeSnoozeMs;
  }
  updateSleepState();
}

export function initBurnIn() {
  document.body.style.padding = shiftRadius + 'px';

  $('burnin-sweep')?.addEventListener('pointerdown', () => {
    lastInteraction = Date.now();
    stopScreenSweep();
    scheduleNextSweep(BURN_IN_CONFIG.sweepIntervalMs);
  });

  $('burnin-sleep')?.addEventListener('pointerdown', () => {
    lastInteraction = Date.now();
    wakeDisplay();
  });

  $('sweepBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    runScreenSweep(true);
  });

  $('sleepBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    manualSleep = true;
    updateSleepState();
  });

  document.addEventListener('pointermove', () => {
    lastInteraction = Date.now();
  });

  document.addEventListener('pointerdown', () => {
    lastInteraction = Date.now();
  });

  document.addEventListener('keydown', (e) => {
    lastInteraction = Date.now();
    if (sleepActive) {
      wakeDisplay();
      return;
    }
    if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      runScreenSweep(true);
      return;
    }
    if (sweepActive) {
      stopScreenSweep();
      scheduleNextSweep(BURN_IN_CONFIG.sweepIntervalMs);
    }
  });

  setInterval(stepPixelShift, BURN_IN_CONFIG.pixelShiftIntervalMs);
  setInterval(updateSleepState, 15000);
  updateSleepState();
  scheduleNextSweep(BURN_IN_CONFIG.sweepIntervalMs);
}
