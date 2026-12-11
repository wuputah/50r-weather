export interface RokuConfig {
  tvIp: string;
  hdmiInput: string;
  port: number;
  timezone: string;
  offHour: number;
  onHour: number;
}

interface RokuRuntime {
  started: boolean;
  timer: ReturnType<typeof setInterval> | null;
  lastOffDate: string | null;
  lastOnDate: string | null;
}

declare global {
  var __lfcRokuRuntime: RokuRuntime | undefined;
}

export function getRokuConfig(): RokuConfig {
  const port = Number(process.env.ROKU_PORT || 8060);
  const offHour = Number(process.env.ROKU_OFF_HOUR ?? 22);
  const onHour = Number(process.env.ROKU_ON_HOUR ?? 7);
  return {
    tvIp: (process.env.ROKU_TV_IP || '').trim(),
    hdmiInput: (process.env.ROKU_HDMI_INPUT || '').trim(),
    port: Number.isFinite(port) ? port : 8060,
    timezone: (process.env.ROKU_TIMEZONE || 'America/Chicago').trim(),
    offHour: Number.isFinite(offHour) ? offHour : 22,
    onHour: Number.isFinite(onHour) ? onHour : 7,
  };
}

export function normalizeRokuInput(value: string | null | undefined): string {
  const raw = (value || '').trim();
  if (!raw) return '';
  const compact = raw.replace(/\s+/g, '');
  const upper = compact.toUpperCase();
  if (upper.startsWith('INPUTHDMI') && /^\d+$/.test(upper.slice(9))) {
    return `InputHDMI${upper.slice(9)}`;
  }
  if (upper.startsWith('HDMI') && /^\d+$/.test(upper.slice(4))) {
    return `InputHDMI${upper.slice(4)}`;
  }
  if (/^\d+$/.test(compact)) {
    return `InputHDMI${compact}`;
  }
  return compact;
}

export function rokuEnabled(cfg = getRokuConfig()): boolean {
  return Boolean(cfg.tvIp);
}

export async function rokuKeypress(key: string, cfg = getRokuConfig()): Promise<boolean> {
  if (!cfg.tvIp) return false;
  const url = `http://${cfg.tvIp}:${cfg.port}/keypress/${encodeURIComponent(key)}`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
    });
    await res.arrayBuffer();
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    console.log(`roku keypress ${key} -> ${cfg.tvIp} OK`);
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`roku keypress ${key} -> ${cfg.tvIp} failed: ${message}`);
    return false;
  }
}

export async function rokuPowerOff(cfg = getRokuConfig()): Promise<boolean> {
  if (!rokuEnabled(cfg)) return false;
  return rokuKeypress('PowerOff', cfg);
}

export async function rokuPowerOn(cfg = getRokuConfig()): Promise<boolean> {
  if (!rokuEnabled(cfg)) return false;
  const ok = await rokuKeypress('PowerOn', cfg);
  const hdmiKey = normalizeRokuInput(cfg.hdmiInput);
  if (ok && hdmiKey) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await rokuKeypress(hdmiKey, cfg);
  }
  return ok;
}

function getLocalClockParts(timezone: string, now = new Date()): {
  date: string;
  hour: number;
  minute: number;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  const rawHour = Number(get('hour'));
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(get('minute')),
  };
}

export function ensureRokuSchedulerStarted(): void {
  const cfg = getRokuConfig();
  if (!rokuEnabled(cfg)) return;

  if (!globalThis.__lfcRokuRuntime) {
    globalThis.__lfcRokuRuntime = {
      started: false,
      timer: null,
      lastOffDate: null,
      lastOnDate: null,
    };
  }
  const rt = globalThis.__lfcRokuRuntime;
  if (rt.started) return;
  rt.started = true;

  console.log(
    `roku scheduler enabled for ${cfg.tvIp} ` +
      `(off ${String(cfg.offHour).padStart(2, '0')}:00, on ${String(cfg.onHour).padStart(2, '0')}:00 ${cfg.timezone})`
  );

  rt.timer = setInterval(() => {
    const liveCfg = getRokuConfig();
    if (!rokuEnabled(liveCfg)) return;
    const { date, hour, minute } = getLocalClockParts(liveCfg.timezone);

    if (hour === liveCfg.offHour && minute < 5 && rt.lastOffDate !== date) {
      void rokuPowerOff(liveCfg).then((ok) => {
        if (ok) rt.lastOffDate = date;
      });
    } else if (hour === liveCfg.onHour && minute < 5 && rt.lastOnDate !== date) {
      void rokuPowerOn(liveCfg).then((ok) => {
        if (ok) rt.lastOnDate = date;
      });
    }
  }, 20_000);
}

export function stopRokuScheduler(): void {
  const rt = globalThis.__lfcRokuRuntime;
  if (!rt) return;
  if (rt.timer) {
    clearInterval(rt.timer);
    rt.timer = null;
  }
  rt.started = false;
}
