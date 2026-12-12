import {
  ADSB_DEFAULT_API_URL,
  ADSB_POLL_INTERVAL_MS,
  ADSB_STALE_MS,
} from '~/config/station';
import { parseAdsbPayload } from '~/lib/traffic';
import type { TrafficSnapshot } from '~/types/traffic';

const USER_AGENT = 'LFC-TV clubhouse display';
const MIN_UPSTREAM_INTERVAL_MS = 1_500;
const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_ERROR_BACKOFF_MS = 15_000;
const FORBIDDEN_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 120_000;

export interface TrafficConfig {
  url: string;
  apiKey: string;
  pollMs: number;
  timeoutMs: number;
}

interface TrafficRuntime {
  snapshot: TrafficSnapshot | null;
  inFlight: Promise<TrafficSnapshot> | null;
  lastAttemptMs: number;
  backoffUntilMs: number;
  configKey: string;
}

declare global {
  var __lfcTrafficRuntime: TrafficRuntime | undefined;
}

function getRuntime(): TrafficRuntime {
  if (!globalThis.__lfcTrafficRuntime) {
    globalThis.__lfcTrafficRuntime = {
      snapshot: null,
      inFlight: null,
      lastAttemptMs: 0,
      backoffUntilMs: 0,
      configKey: '',
    };
  }
  return globalThis.__lfcTrafficRuntime;
}

export function resetTrafficCache(): void {
  globalThis.__lfcTrafficRuntime = {
    snapshot: null,
    inFlight: null,
    lastAttemptMs: 0,
    backoffUntilMs: 0,
    configKey: '',
  };
}

export function getTrafficConfig(): TrafficConfig {
  const url = (process.env.ADSB_API_URL || '').trim() || ADSB_DEFAULT_API_URL;
  const apiKey = (process.env.ADSB_API_KEY || '').trim();
  const rawPoll = Number(process.env.ADSB_POLL_MS ?? ADSB_POLL_INTERVAL_MS);
  const pollMs = Number.isFinite(rawPoll)
    ? Math.max(MIN_UPSTREAM_INTERVAL_MS, rawPoll)
    : ADSB_POLL_INTERVAL_MS;

  return {
    url,
    apiKey,
    pollMs,
    timeoutMs: REQUEST_TIMEOUT_MS,
  };
}

function sourceLabel(url: string): string {
  try {
    const host = new URL(url).hostname;
    if (host === 'opendata.adsb.fi') return 'adsb.fi';
    return host || 'adsb';
  } catch {
    return 'adsb';
  }
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(MAX_BACKOFF_MS, Math.max(5_000, Math.round(seconds * 1000)));
  }
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) {
      return Math.min(MAX_BACKOFF_MS, Math.max(5_000, diff));
    }
  }
  return null;
}

class UpstreamHttpError extends Error {
  status: number;
  retryAfterMs: number | null;

  constructor(status: number, statusText: string, retryAfterMs: number | null) {
    super(`HTTP ${status} ${statusText}`.trim());
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function buildFallbackSnapshot(
  rt: TrafficRuntime,
  nowMs: number,
  source: string,
  error?: string
): TrafficSnapshot {
  const prev = rt.snapshot;
  if (prev && prev.fetchedMs > 0 && nowMs - prev.fetchedMs <= ADSB_STALE_MS) {
    return {
      ...prev,
      serverNowMs: nowMs,
      ...(error ? { error } : {}),
    };
  }
  return {
    aircraft: [],
    fetchedMs: 0,
    upstreamNowMs: 0,
    serverNowMs: nowMs,
    source,
    ...(error ? { error } : {}),
  };
}

export async function getTrafficSnapshot(
  fetchImpl: typeof fetch = fetch,
  nowFn: () => number = Date.now,
  cfg: TrafficConfig = getTrafficConfig()
): Promise<TrafficSnapshot> {
  const rt = getRuntime();
  const configKey = `${cfg.url}|${cfg.apiKey}|${cfg.pollMs}`;
  if (rt.configKey !== configKey) {
    rt.snapshot = null;
    rt.inFlight = null;
    rt.lastAttemptMs = 0;
    rt.backoffUntilMs = 0;
    rt.configKey = configKey;
  }

  const now = nowFn();
  const source = sourceLabel(cfg.url);
  const minSpacingMs = Math.max(MIN_UPSTREAM_INTERVAL_MS, cfg.pollMs);

  if (rt.snapshot && rt.snapshot.fetchedMs > 0 && now - rt.snapshot.fetchedMs < cfg.pollMs) {
    return { ...rt.snapshot, serverNowMs: now };
  }

  if (rt.inFlight) {
    return rt.inFlight;
  }

  if (now < rt.backoffUntilMs) {
    return buildFallbackSnapshot(rt, now, source, rt.snapshot?.error || 'Traffic feed cooling down');
  }

  if (rt.lastAttemptMs > 0 && now - rt.lastAttemptMs < minSpacingMs) {
    return buildFallbackSnapshot(rt, now, source, rt.snapshot?.error);
  }

  rt.lastAttemptMs = now;
  const run = (async (): Promise<TrafficSnapshot> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Request timed out')), cfg.timeoutMs);

    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      };
      if (cfg.apiKey) {
        headers['x-api-key'] = cfg.apiKey;
      }

      const res = await fetchImpl(cfg.url, { headers, signal: controller.signal });
      if (!res.ok) {
        throw new UpstreamHttpError(
          res.status,
          res.statusText,
          parseRetryAfterMs(res.headers.get('retry-after'))
        );
      }

      const data: unknown = await res.json();
      const fetchedMs = nowFn();
      const parsed = parseAdsbPayload(data, fetchedMs, source);
      rt.snapshot = parsed;
      rt.backoffUntilMs = 0;
      return { ...parsed, serverNowMs: fetchedMs };
    } catch (err) {
      const errNow = nowFn();
      const message = err instanceof Error ? err.message : String(err);
      let backoffMs = DEFAULT_ERROR_BACKOFF_MS;
      if (err instanceof UpstreamHttpError) {
        if (err.retryAfterMs !== null) {
          backoffMs = err.retryAfterMs;
        } else if (err.status === 403 || err.status === 429) {
          backoffMs = FORBIDDEN_BACKOFF_MS;
        }
      }
      rt.backoffUntilMs = errNow + backoffMs;
      console.error(`[traffic] ${source}:`, message);
      const fallback = buildFallbackSnapshot(rt, errNow, source, message);
      if (rt.snapshot) {
        rt.snapshot = { ...rt.snapshot, error: message };
      }
      return fallback;
    } finally {
      clearTimeout(timer);
      rt.inFlight = null;
    }
  })();

  rt.inFlight = run;
  return run;
}
