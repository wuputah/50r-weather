import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ADSB_DEFAULT_API_URL, ADSB_STALE_MS } from '~/config/station';
import { fetchAircraftPhoto, resetAircraftPhotoCache } from '~/lib/aircraftPhotos';
import { lookupAircraftDescription } from '~/lib/aircraftTypes';
import { boxesOverlap, layoutTrafficLabels, projectAircraft } from '~/lib/radarMath';
import {
  extrapolateAircraftPosition,
  filterTrafficAircraft,
  formatAircraftAltitudeTag,
  formatAircraftMapLabel,
  formatVerticalRate,
  getMockTraffic,
  parseAdsbPayload,
} from '~/lib/traffic';
import { getTrafficSnapshot, resetTrafficCache, type TrafficConfig } from '~/server/trafficCache';

describe('ADS-B payload normalization & formatting', () => {
  it('parses adsb.fi v3 ac payloads, trims strings, handles ground, and drops invalid/stale entries', () => {
    const fetchedMs = 1_700_000_000_000;
    const snap = parseAdsbPayload(
      {
        now: 1_700_000_000.5,
        ac: [
          {
            hex: 'A641C2',
            flight: 'N501LF  ',
            r: 'N501LF',
            t: 'C172',
            lat: 29.86,
            lon: -97.68,
            alt_baro: 2400,
            gs: 95.4,
            track: 365.2,
            baro_rate: 450,
            squawk: '1200',
            seen_pos: 1.2,
          },
          {
            hex: 'A641C2',
            flight: 'N501LF',
            lat: 29.85,
            lon: -97.67,
            alt_baro: 2300,
            seen_pos: 12, // older duplicate should be ignored
          },
          {
            hex: 'abc123',
            r: 'N999TX',
            lat: 30.19,
            lon: -97.66,
            alt_baro: 'ground',
            gs: 12,
            seen_pos: 0.5,
          },
          { hex: 'dead01', lat: 0, lon: 0, alt_baro: 3000, seen_pos: 1 }, // invalid (0,0)
          { hex: 'dead02', lat: 29.9, lon: -97.7, alt_baro: 4000, seen_pos: 75 }, // stale > 60s
        ],
      },
      fetchedMs,
      'adsb.fi'
    );

    expect(snap.upstreamNowMs).toBe(1_700_000_000_500);
    expect(snap.aircraft).toHaveLength(2);

    const skyhawk = snap.aircraft.find((a) => a.hex === 'a641c2');
    expect(skyhawk).toMatchObject({
      hex: 'a641c2',
      callsign: 'N501LF',
      typeCode: 'C172',
      altFt: 2400,
      onGround: false,
      gsKt: 95.4,
      trackDeg: 5.2,
      vertRateFpm: 450,
      squawk: '1200',
      seenPosSec: 1.2,
    });

    const groundTarget = snap.aircraft.find((a) => a.hex === 'abc123');
    expect(groundTarget).toMatchObject({
      callsign: 'N999TX',
      onGround: true,
      altFt: null,
    });
  });

  it('also supports readsb aircraft array and millisecond timestamps', () => {
    const snap = parseAdsbPayload({
      now: 1_700_000_000_000,
      aircraft: [{ hex: 'a1b2c3', flight: 'SWA100 ', lat: 30.1, lon: -97.7, alt_geom: 5100 }],
    });
    expect(snap.upstreamNowMs).toBe(1_700_000_000_000);
    expect(snap.aircraft[0]).toMatchObject({
      callsign: 'SWA100',
      altFt: 5100,
    });
  });

  it('formats map labels (type preferred over callsign), altitude tags, and vertical rates cleanly', () => {
    expect(formatAircraftMapLabel({ typeCode: 'B738', callsign: 'SWA1420' })).toBe('B738');
    expect(formatAircraftMapLabel({ typeCode: undefined, callsign: 'N501LF' })).toBe('N501LF');

    expect(formatAircraftAltitudeTag({ altFt: 840, onGround: false, vertRateFpm: 500 })).toBe('800↑');
    expect(formatAircraftAltitudeTag({ altFt: 3400, onGround: false, vertRateFpm: -600 })).toBe('3400↓');
    expect(formatAircraftAltitudeTag({ altFt: 11100, onGround: false, vertRateFpm: 0 })).toBe('11100');
    expect(formatAircraftAltitudeTag({ altFt: 35000, onGround: false, vertRateFpm: 0 })).toBe('FL350');
    expect(formatAircraftAltitudeTag({ altFt: null, onGround: true, vertRateFpm: null })).toBe('GND');
    expect(formatVerticalRate(40)).toBe('Level');
    expect(formatVerticalRate(650)).toBe('+650 fpm');
    expect(formatVerticalRate(-500)).toBe('-500 fpm');
  });
});

describe('traffic filtering, extrapolation, and projection', () => {
  it('filters altitude bands and hides ground traffic unless zoomed in during All mode', () => {
    const list = [
      { hex: '1', callsign: 'LOW', lat: 29.85, lon: -97.67, altFt: 3500, onGround: false, gsKt: 110, trackDeg: 0, vertRateFpm: 0, seenPosSec: 1 },
      { hex: '2', callsign: 'HIGH', lat: 29.85, lon: -97.67, altFt: 36000, onGround: false, gsKt: 450, trackDeg: 90, vertRateFpm: 0, seenPosSec: 1 },
      { hex: '3', callsign: 'GND', lat: 30.19, lon: -97.67, altFt: null, onGround: true, gsKt: 15, trackDeg: 180, vertRateFpm: 0, seenPosSec: 1 },
    ];

    expect(filterTrafficAircraft(list, 'low', 9).map((a) => a.hex)).toEqual(['1']);
    expect(filterTrafficAircraft(list, 'all', 9).map((a) => a.hex)).toEqual(['1', '2']);
    expect(filterTrafficAircraft(list, 'all', 11).map((a) => a.hex)).toEqual(['1', '2', '3']);
  });

  it('extrapolates airborne aircraft along track and caps stale extrapolation', () => {
    const base = { lat: 29.85, lon: -97.67, onGround: false, gsKt: 180, trackDeg: 0 };
    // 180 kt north for 10s = 0.5 NM = 0.5 / 60 deg lat
    const moved10 = extrapolateAircraftPosition(base, 1_000_000, 1_010_000);
    expect(moved10.lat - base.lat).toBeCloseTo(0.5 / 60, 6);
    expect(moved10.lon).toBeCloseTo(base.lon, 6);

    // Extrapolation caps at 20 seconds
    const moved20 = extrapolateAircraftPosition(base, 1_000_000, 1_020_000);
    const moved60 = extrapolateAircraftPosition(base, 1_000_000, 1_060_000);
    expect(moved60.lat).toBeCloseTo(moved20.lat, 8);

    // Ground targets do not drift
    const grounded = extrapolateAircraftPosition({ ...base, onGround: true }, 1_000_000, 1_010_000);
    expect(grounded).toEqual({ lat: base.lat, lon: base.lon });
  });

  it('projects visible mock traffic and draws low-altitude traffic last (on top)', () => {
    const nowMs = 1_700_000_000_000;
    const mockSnap = getMockTraffic('ifr', nowMs);
    expect(mockSnap).not.toBeNull();
    expect(getMockTraffic('lifr', nowMs)).not.toBeNull();
    expect(getMockTraffic('mvfr', nowMs)).not.toBeNull();
    expect(getMockTraffic('unknown', nowMs)).toBeNull();

    const projected = projectAircraft(9, 29.8503, -97.6724, 800, 600, mockSnap, 'all', nowMs);
    expect(projected.length).toBeGreaterThanOrEqual(5);
    // High-alt aircraft come before low-alt aircraft in draw order
    const firstLowIdx = projected.findIndex((p) => p.isLowAlt);
    const lastHighIdx = projected.map((p) => p.isLowAlt).lastIndexOf(false);
    expect(lastHighIdx).toBeGreaterThanOrEqual(0);
    expect(firstLowIdx).toBeGreaterThan(lastHighIdx);

    // Stale snapshots older than ADSB_STALE_MS yield no projected targets
    expect(projectAircraft(9, 29.8503, -97.6724, 800, 600, mockSnap, 'all', nowMs + ADSB_STALE_MS + 1)).toEqual([]);
  });

  it('prevents traffic labels from overlapping neighboring aircraft icons or each other', () => {
    const nowMs = 1_700_000_000_000;
    const snap = {
      fetchedMs: nowMs,
      upstreamNowMs: nowMs,
      source: 'adsb.fi',
      aircraft: [
        {
          hex: 'a1',
          callsign: 'AAL1',
          typeCode: 'A21N',
          lat: 30.35,
          lon: -97.60,
          altFt: 7200,
          onGround: false,
          gsKt: 240,
          trackDeg: 180,
          vertRateFpm: -600,
          seenPosSec: 0.4,
        },
        {
          hex: 'a2',
          callsign: 'N42DA',
          typeCode: 'DA42',
          lat: 30.34,
          lon: -97.61,
          altFt: 2900,
          onGround: false,
          gsKt: 140,
          trackDeg: 90,
          vertRateFpm: 0,
          seenPosSec: 0.4,
        },
      ],
    };

    const projected = projectAircraft(9, 29.8503, -97.6724, 600, 480, snap, 'low', nowMs);
    expect(projected).toHaveLength(2);
    const placed = layoutTrafficLabels(projected, [], 600, 480, 9, 1);
    expect(placed).toHaveLength(2);
    expect(boxesOverlap(placed[0].box, placed[1].box)).toBe(false);

    // Every label must also stay clear of EVERY aircraft icon box
    for (const label of placed) {
      for (const p of projected) {
        const iconBox = { x1: p.x - 7.5, y1: p.y - 7.5, x2: p.x + 7.5, y2: p.y + 7.5 };
        expect(boxesOverlap(label.box, iconBox)).toBe(false);
      }
    }
  });
});

describe('server traffic cache & adsb.fi rate-limit safety', () => {
  const testCfg: TrafficConfig = {
    url: ADSB_DEFAULT_API_URL,
    apiKey: '',
    pollMs: 8_000,
    timeoutMs: 5_000,
  };

  beforeEach(() => {
    resetTrafficCache();
  });

  it('queries adsb.fi, caches within pollMs, and coalesces concurrent requests', async () => {
    let now = 1_700_000_000_000;
    let resolveFetch!: (res: Response) => void;
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const p1 = getTrafficSnapshot(mockFetch, () => now, testCfg);
    const p2 = getTrafficSnapshot(mockFetch, () => now, testCfg);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      'https://opendata.adsb.fi/api/v3/lat/29.8503/lon/-97.6724/dist/50'
    );

    resolveFetch(
      new Response(
        JSON.stringify({
          now: 1_700_000_000,
          ac: [{ hex: 'a11111', flight: 'N123AB', lat: 29.9, lon: -97.7, alt_baro: 4200 }],
        }),
        { status: 200 }
      )
    );

    const [s1, s2] = await Promise.all([p1, p2]);
    expect(s1.aircraft).toHaveLength(1);
    expect(s2.aircraft).toHaveLength(1);

    // Within 8s poll window -> cached without hitting upstream
    now += 4_000;
    const s3 = await getTrafficSnapshot(mockFetch, () => now, testCfg);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(s3.aircraft[0]?.callsign).toBe('N123AB');

    // Past 8s poll window -> refreshes upstream
    now += 5_000;
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ now: 1_700_000_009, ac: [] }), { status: 200 })
    );
    const s4 = await getTrafficSnapshot(mockFetch, () => now, testCfg);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(s4.aircraft).toHaveLength(0);
  });

  it('respects 429 Retry-After backoff and retains recent aircraft until ADSB_STALE_MS', async () => {
    let now = 1_700_000_000_000;
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            now: 1_700_000_000,
            ac: [{ hex: 'a22222', flight: 'N222CD', lat: 29.86, lon: -97.68, alt_baro: 2500 }],
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response('Rate limited', {
          status: 429,
          statusText: 'Too Many Requests',
          headers: { 'Retry-After': '20' },
        })
      );

    const initial = await getTrafficSnapshot(mockFetch, () => now, testCfg);
    expect(initial.aircraft).toHaveLength(1);

    // Trigger 429 at +10s -> keeps last known aircraft and enters 20s cooldown
    now += 10_000;
    const throttled = await getTrafficSnapshot(mockFetch, () => now, testCfg);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(throttled.error).toContain('429');
    expect(throttled.aircraft).toHaveLength(1);

    // During 20s cooldown -> does NOT hit upstream again
    now += 10_000;
    const cooling = await getTrafficSnapshot(mockFetch, () => now, testCfg);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(cooling.aircraft).toHaveLength(1);

    // Past ADSB_STALE_MS (45s) while still failing -> clears stale aircraft
    now += ADSB_STALE_MS;
    mockFetch.mockResolvedValueOnce(new Response('Down', { status: 503, statusText: 'Unavailable' }));
    const expired = await getTrafficSnapshot(mockFetch, () => now, testCfg);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(expired.aircraft).toHaveLength(0);
    expect(expired.error).toContain('503');
  });

  it('expands ICAO type codes to human-readable aircraft names', () => {
    expect(lookupAircraftDescription('B39M')).toBe('Boeing 737 MAX 9');
    expect(lookupAircraftDescription('b738')).toBe('Boeing 737-800');
    expect(lookupAircraftDescription('C172')).toBe('Cessna 172 Skyhawk');
    expect(lookupAircraftDescription('A169')).toBe('Leonardo AW169');
    expect(lookupAircraftDescription('P46T')).toBe('Piper PA-46T Malibu Meridian / M500 / M600');
    expect(lookupAircraftDescription('UNKNOWN')).toBe('');
    expect(lookupAircraftDescription(undefined)).toBe('');
  });

  it('fetches and caches aircraft photos from Planespotters by ICAO hex', async () => {
    resetAircraftPhotoCache();
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          photos: [
            {
              thumbnail: { src: 'https://t.plnspttrs.net/thumb.jpg' },
              thumbnail_large: { src: 'https://t.plnspttrs.net/large.jpg' },
              photographer: 'Jane Doe',
              link: 'https://www.planespotters.net/photo/1',
            },
          ],
        }),
        { status: 200 }
      )
    );

    const [first, second] = await Promise.all([
      fetchAircraftPhoto('ACBE34', mockFetch),
      fetchAircraftPhoto('acbe34', mockFetch),
    ]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith('https://api.planespotters.net/pub/photos/hex/acbe34');
    expect(first).toEqual({
      src: 'https://t.plnspttrs.net/large.jpg',
      photographer: 'Jane Doe',
      link: 'https://www.planespotters.net/photo/1',
    });
    expect(second).toEqual(first);

    // Cached hit does not call fetch again
    const third = await fetchAircraftPhoto('acbe34', mockFetch);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(third).toEqual(first);

    // Invalid hex skips fetch
    expect(await fetchAircraftPhoto('mock1', mockFetch)).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
