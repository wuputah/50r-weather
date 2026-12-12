export type TileStatus = 'loading' | 'loaded' | 'error';

export interface TileImageLike {
  naturalWidth: number;
  naturalHeight: number;
}

export interface TileEntry<TImg extends TileImageLike = HTMLImageElement> {
  key: string;
  layer: string;
  z: number;
  x: number;
  y: number;
  status: TileStatus;
  img: TImg | null;
  retryAt: number;
}

export interface TileRequest {
  key: string;
  layer: string;
  z: number;
  x: number;
  y: number;
  url: string;
  priority: number;
}

export type TileLoaderFn<TImg extends TileImageLike> = (
  url: string,
  onDone: (img: TImg | null) => void
) => () => void;

export type TileFallbackMatch<TImg extends TileImageLike = HTMLImageElement> =
  | { kind: 'exact'; img: TImg }
  | { kind: 'crop'; img: TImg; sxRatio: number; syRatio: number; sizeRatio: number }
  | { kind: 'children'; items: Array<{ img: TImg; ix: 0 | 1; iy: 0 | 1 }> };

export interface LayerStats {
  total: number;
  loaded: number;
  loading: number;
  errored: number;
}

export interface RadarTileCacheOptions<TImg extends TileImageLike> {
  maxEntries?: number;
  maxConcurrent?: number;
  errorRetryMs?: number;
  loader?: TileLoaderFn<TImg>;
  onTileUpdate?: () => void;
}

const DEFAULT_MAX_ENTRIES = 2400;
const DEFAULT_MAX_CONCURRENT = 6;
const DEFAULT_ERROR_RETRY_MS = 60_000;
const TILE_TIMEOUT_MS = 12_000;

export function tileKey(layer: string, z: number, x: number, y: number): string {
  return `${layer}:${z}:${x}:${y}`;
}

export function wrapTileX(x: number, z: number): number {
  const n = 2 ** z;
  return ((x % n) + n) % n;
}

/**
 * Loads a tile via HTMLImageElement without setting crossOrigin so raster layers
 * that omit CORS headers still render into a 2D canvas.
 */
export function defaultBrowserTileLoader(
  url: string,
  onDone: (img: HTMLImageElement | null) => void
): () => void {
  const img = new Image();
  let settled = false;

  const finish = (result: HTMLImageElement | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    img.onload = null;
    img.onerror = null;
    onDone(result);
  };

  const timer = setTimeout(() => finish(null), TILE_TIMEOUT_MS);
  img.onload = () => {
    if (settled) return;
    if (img.naturalWidth <= 0) {
      finish(null);
      return;
    }
    if (typeof img.decode === 'function') {
      img
        .decode()
        .catch(() => {})
        .finally(() => finish(img.naturalWidth > 0 ? img : null));
    } else {
      finish(img);
    }
  };
  img.onerror = () => finish(null);
  img.src = url;

  return () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    img.onload = null;
    img.onerror = null;
    img.src = '';
  };
}

export class RadarTileCache<TImg extends TileImageLike = HTMLImageElement> {
  private readonly entries = new Map<string, TileEntry<TImg>>();
  private readonly inFlight = new Map<string, () => void>();
  private pendingQueue: TileRequest[] = [];
  private destroyed = false;

  private readonly maxEntries: number;
  private readonly maxConcurrent: number;
  private readonly errorRetryMs: number;
  private readonly loader: TileLoaderFn<TImg>;
  private readonly onTileUpdate?: () => void;

  constructor(options: RadarTileCacheOptions<TImg> = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
    this.errorRetryMs = options.errorRetryMs ?? DEFAULT_ERROR_RETRY_MS;
    this.loader =
      options.loader ?? (defaultBrowserTileLoader as unknown as TileLoaderFn<TImg>);
    this.onTileUpdate = options.onTileUpdate;
  }

  private touch(key: string, entry: TileEntry<TImg>): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  private evictIfNeeded(): void {
    while (this.entries.size > this.maxEntries) {
      let evicted = false;
      for (const [k, entry] of this.entries) {
        if (entry.status !== 'loading') {
          this.entries.delete(k);
          evicted = true;
          break;
        }
      }
      if (!evicted) break;
    }
  }

  private pumpQueue(nowMs: number): void {
    if (this.destroyed) return;
    while (this.inFlight.size < this.maxConcurrent && this.pendingQueue.length > 0) {
      const req = this.pendingQueue.shift()!;
      if (this.inFlight.has(req.key)) continue;

      const existing = this.entries.get(req.key);
      if (existing) {
        if (existing.status === 'loaded' || existing.status === 'loading') continue;
        if (existing.status === 'error' && nowMs < existing.retryAt) continue;
      }

      const loadingEntry: TileEntry<TImg> = {
        key: req.key,
        layer: req.layer,
        z: req.z,
        x: req.x,
        y: req.y,
        status: 'loading',
        img: null,
        retryAt: 0,
      };
      this.touch(req.key, loadingEntry);
      this.evictIfNeeded();

      let synchronousDone = false;
      this.inFlight.set(req.key, () => {});
      const cancel = this.loader(req.url, (img) => {
        synchronousDone = true;
        if (this.destroyed || !this.inFlight.has(req.key)) {
          this.inFlight.delete(req.key);
          return;
        }
        this.inFlight.delete(req.key);

        const doneAt = Date.now();
        if (img && img.naturalWidth > 0) {
          this.touch(req.key, {
            key: req.key,
            layer: req.layer,
            z: req.z,
            x: req.x,
            y: req.y,
            status: 'loaded',
            img,
            retryAt: 0,
          });
        } else {
          this.touch(req.key, {
            key: req.key,
            layer: req.layer,
            z: req.z,
            x: req.x,
            y: req.y,
            status: 'error',
            img: null,
            retryAt: doneAt + this.errorRetryMs,
          });
        }
        this.evictIfNeeded();
        this.pumpQueue(doneAt);
        this.onTileUpdate?.();
      });

      if (!synchronousDone && this.inFlight.has(req.key)) {
        this.inFlight.set(req.key, cancel);
      }
    }
  }

  syncDesired(requests: TileRequest[], nowMs = Date.now()): void {
    if (this.destroyed) return;

    const desired = new Map<string, TileRequest>();
    for (const req of requests) {
      const prev = desired.get(req.key);
      if (!prev || req.priority < prev.priority) {
        desired.set(req.key, req);
      }
    }

    // Abort in-flight tiles that are no longer needed for the current view
    for (const [key, cancel] of this.inFlight) {
      if (!desired.has(key)) {
        this.inFlight.delete(key);
        const existing = this.entries.get(key);
        if (existing?.status === 'loading') {
          this.entries.delete(key);
        }
        cancel();
      }
    }

    const nextQueue: TileRequest[] = [];
    for (const req of desired.values()) {
      const existing = this.entries.get(req.key);
      if (existing) {
        if (existing.status === 'loaded') {
          this.touch(req.key, existing);
          continue;
        }
        if (existing.status === 'loading') continue;
        if (existing.status === 'error' && nowMs < existing.retryAt) continue;
      }
      nextQueue.push(req);
    }

    nextQueue.sort((a, b) => a.priority - b.priority);
    this.pendingQueue = nextQueue;
    this.pumpQueue(nowMs);
  }

  getLoaded(layer: string, z: number, x: number, y: number): TImg | null {
    const key = tileKey(layer, z, x, y);
    const entry = this.entries.get(key);
    if (entry && entry.status === 'loaded' && entry.img) {
      this.touch(key, entry);
      return entry.img;
    }
    return null;
  }

  getFallback(
    layer: string,
    z: number,
    x: number,
    y: number,
    minZoom = 6,
    maxZoom = 12
  ): TileFallbackMatch<TImg> | null {
    const exact = this.getLoaded(layer, z, x, y);
    if (exact) {
      return { kind: 'exact', img: exact };
    }

    for (let dz = 1; dz <= 2; dz++) {
      const az = z - dz;
      if (az < minZoom) break;
      const factor = 1 << dz;
      const ax = Math.floor(x / factor);
      const ay = Math.floor(y / factor);
      const ancestor = this.getLoaded(layer, az, ax, ay);
      if (ancestor) {
        return {
          kind: 'crop',
          img: ancestor,
          sxRatio: (x % factor) / factor,
          syRatio: (y % factor) / factor,
          sizeRatio: 1 / factor,
        };
      }
    }

    const cz = z + 1;
    if (cz <= maxZoom) {
      const items: Array<{ img: TImg; ix: 0 | 1; iy: 0 | 1 }> = [];
      for (const iy of [0, 1] as const) {
        for (const ix of [0, 1] as const) {
          const child = this.getLoaded(layer, cz, x * 2 + ix, y * 2 + iy);
          if (child) items.push({ img: child, ix, iy });
        }
      }
      if (items.length > 0) {
        return { kind: 'children', items };
      }
    }

    return null;
  }

  getLayerStats(
    layer: string,
    z: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number
  ): LayerStats {
    let total = 0;
    let loaded = 0;
    let loading = 0;
    let errored = 0;

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        total++;
        const key = tileKey(layer, z, wrapTileX(x, z), y);
        const entry = this.entries.get(key);
        if (entry?.status === 'loaded') {
          loaded++;
        } else if (entry?.status === 'loading' || this.pendingQueue.some((q) => q.key === key)) {
          loading++;
        } else if (entry?.status === 'error') {
          errored++;
        }
      }
    }

    return { total, loaded, loading, errored };
  }

  size(): number {
    return this.entries.size;
  }

  inFlightCount(): number {
    return this.inFlight.size;
  }

  pendingCount(): number {
    return this.pendingQueue.length;
  }

  hasDueErrors(nowMs = Date.now()): boolean {
    for (const entry of this.entries.values()) {
      if (entry.status === 'error' && nowMs >= entry.retryAt) return true;
    }
    return false;
  }

  destroy(): void {
    this.destroyed = true;
    for (const cancel of this.inFlight.values()) {
      cancel();
    }
    this.inFlight.clear();
    this.pendingQueue = [];
    this.entries.clear();
  }
}
