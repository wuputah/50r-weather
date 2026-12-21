import { useEffect, useState } from 'react';
import { lookupAircraftDescription } from '~/lib/aircraftTypes';

export interface AircraftPhoto {
  src: string;
  photographer: string;
  link: string;
  isGeneric?: boolean;
}

const MAX_CACHE_ENTRIES = 200;
const photoCache = new Map<string, AircraftPhoto | null>();
const inFlight = new Map<string, Promise<AircraftPhoto | null>>();
const typePhotoCache = new Map<string, AircraftPhoto | null>();
const typeInFlight = new Map<string, Promise<AircraftPhoto | null>>();

/**
 * Optional curated local/static overrides keyed by ICAO type designator.
 * Used before falling back to Wikipedia summary thumbnails.
 */
const CURATED_TYPE_PHOTOS: Record<string, AircraftPhoto> = {};

function normalizeHex(hex: string | null | undefined): string | null {
  if (!hex) return null;
  const clean = hex.trim().toLowerCase();
  return /^[0-9a-f]{6}$/.test(clean) ? clean : null;
}

function setCached(map: Map<string, AircraftPhoto | null>, key: string, value: AircraftPhoto | null): void {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

export async function fetchAircraftPhoto(
  hex: string | null | undefined,
  fetchFn: typeof fetch = fetch
): Promise<AircraftPhoto | null> {
  const key = normalizeHex(hex);
  if (!key) return null;

  if (photoCache.has(key)) {
    return photoCache.get(key) ?? null;
  }

  const pending = inFlight.get(key);
  if (pending) return pending;

  const task = (async (): Promise<AircraftPhoto | null> => {
    try {
      const res = await fetchFn(`https://api.planespotters.net/pub/photos/hex/${key}`);
      if (!res.ok) {
        setCached(photoCache, key, null);
        return null;
      }
      const data = (await res.json()) as {
        photos?: Array<{
          thumbnail?: { src?: string };
          thumbnail_large?: { src?: string };
          photographer?: string;
          link?: string;
        }>;
      };
      const first = data?.photos?.[0];
      const src = first?.thumbnail_large?.src || first?.thumbnail?.src || '';
      if (!src) {
        setCached(photoCache, key, null);
        return null;
      }
      const result: AircraftPhoto = {
        src,
        photographer: first?.photographer?.trim() || '',
        link: first?.link?.trim() || '',
      };
      setCached(photoCache, key, result);
      return result;
    } catch {
      setCached(photoCache, key, null);
      return null;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, task);
  return task;
}

export async function fetchTypeFallbackPhoto(
  typeCode: string | null | undefined,
  fetchFn: typeof fetch = fetch
): Promise<AircraftPhoto | null> {
  if (!typeCode) return null;
  const upper = typeCode.trim().toUpperCase();
  if (!upper) return null;

  const curated = CURATED_TYPE_PHOTOS[upper];
  if (curated) return curated;

  if (typePhotoCache.has(upper)) {
    return typePhotoCache.get(upper) ?? null;
  }

  const pending = typeInFlight.get(upper);
  if (pending) return pending;

  const description = lookupAircraftDescription(upper);
  if (!description) {
    setCached(typePhotoCache, upper, null);
    return null;
  }

  const query = description.split(' / ')[0].trim();
  const task = (async (): Promise<AircraftPhoto | null> => {
    try {
      const res = await fetchFn(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(query)}`
      );
      if (!res.ok) {
        setCached(typePhotoCache, upper, null);
        return null;
      }
      const data = (await res.json()) as {
        thumbnail?: { source?: string };
        content_urls?: { desktop?: { page?: string } };
      };
      const src = data?.thumbnail?.source || '';
      if (!src) {
        setCached(typePhotoCache, upper, null);
        return null;
      }
      const result: AircraftPhoto = {
        src,
        photographer: `Example ${upper}`,
        link: data?.content_urls?.desktop?.page || '',
        isGeneric: true,
      };
      setCached(typePhotoCache, upper, result);
      return result;
    } catch {
      setCached(typePhotoCache, upper, null);
      return null;
    } finally {
      typeInFlight.delete(upper);
    }
  })();

  typeInFlight.set(upper, task);
  return task;
}

export function resetAircraftPhotoCache(): void {
  photoCache.clear();
  inFlight.clear();
  typePhotoCache.clear();
  typeInFlight.clear();
}

export function useAircraftPhoto(
  hex: string | null | undefined,
  typeCode?: string | null
): AircraftPhoto | null {
  const key = normalizeHex(hex);
  const typeKey = typeCode?.trim().toUpperCase() || null;

  const [photo, setPhoto] = useState<AircraftPhoto | null>(() => {
    if (key && photoCache.has(key)) {
      const exact = photoCache.get(key);
      if (exact) return exact;
    }
    if (typeKey && (CURATED_TYPE_PHOTOS[typeKey] || typePhotoCache.has(typeKey))) {
      return CURATED_TYPE_PHOTOS[typeKey] ?? typePhotoCache.get(typeKey) ?? null;
    }
    return null;
  });

  useEffect(() => {
    if (!key && !typeKey) {
      setPhoto(null);
      return;
    }

    let active = true;
    setPhoto(null);

    void (async () => {
      const exact = key ? await fetchAircraftPhoto(key) : null;
      if (!active) return;
      if (exact) {
        setPhoto(exact);
        return;
      }
      if (typeKey) {
        const fallback = await fetchTypeFallbackPhoto(typeKey);
        if (active) setPhoto(fallback);
      }
    })();

    return () => {
      active = false;
    };
  }, [key, typeKey]);

  return photo;
}
