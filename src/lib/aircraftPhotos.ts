import { useEffect, useState } from 'react';

export interface AircraftPhoto {
  src: string;
  photographer: string;
  link: string;
}

const MAX_CACHE_ENTRIES = 200;
const photoCache = new Map<string, AircraftPhoto | null>();
const inFlight = new Map<string, Promise<AircraftPhoto | null>>();

function normalizeHex(hex: string | null | undefined): string | null {
  if (!hex) return null;
  const clean = hex.trim().toLowerCase();
  return /^[0-9a-f]{6}$/.test(clean) ? clean : null;
}

function setCached(key: string, value: AircraftPhoto | null): void {
  if (photoCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = photoCache.keys().next().value;
    if (oldest !== undefined) photoCache.delete(oldest);
  }
  photoCache.set(key, value);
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
        setCached(key, null);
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
        setCached(key, null);
        return null;
      }
      const result: AircraftPhoto = {
        src,
        photographer: first?.photographer?.trim() || '',
        link: first?.link?.trim() || '',
      };
      setCached(key, result);
      return result;
    } catch {
      setCached(key, null);
      return null;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, task);
  return task;
}

export function resetAircraftPhotoCache(): void {
  photoCache.clear();
  inFlight.clear();
}

export function useAircraftPhoto(hex: string | null | undefined): AircraftPhoto | null {
  const key = normalizeHex(hex);
  const [photo, setPhoto] = useState<AircraftPhoto | null>(() =>
    key && photoCache.has(key) ? (photoCache.get(key) ?? null) : null
  );

  useEffect(() => {
    if (!key) {
      setPhoto(null);
      return;
    }
    if (photoCache.has(key)) {
      setPhoto(photoCache.get(key) ?? null);
      return;
    }

    let active = true;
    setPhoto(null);
    void fetchAircraftPhoto(key).then((res) => {
      if (active) setPhoto(res);
    });
    return () => {
      active = false;
    };
  }, [key]);

  return photo;
}
