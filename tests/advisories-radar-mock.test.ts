import { describe, expect, it } from 'vitest';
import { getActiveSigmets, getAdvisories } from '~/lib/advisories';
import { getMockWeather } from '~/lib/mock';
import { buildBarbFeathers, pointInRing, projectMap, projectSigmets } from '~/lib/radarMath';
import { normalizeRokuInput } from '~/server/rokuScheduler';
import type { WeatherCache } from '~/types/weather';

describe('50 NM aviation advisories', () => {
  it('detects polygon containment, ignores FZL lines and expired SIGMETs, and deduplicates', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = nowMs / 1000;
    const cache: WeatherCache = {
      sigmet: {
        fetched: nowSec,
        data: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: {
                type: 'Polygon',
                coordinates: [
                  [
                    [-98.0, 29.5],
                    [-97.3, 29.5],
                    [-97.3, 30.1],
                    [-98.0, 30.1],
                    [-98.0, 29.5],
                  ],
                ],
              },
              properties: {
                hazard: 'CONVECTIVE',
                severity: 'SEV',
                validTimeFrom: nowSec - 600,
                validTimeTo: nowSec + 1800,
              },
            },
            {
              type: 'Feature',
              geometry: {
                type: 'Polygon',
                coordinates: [
                  [
                    [-98.0, 29.5],
                    [-97.3, 29.5],
                    [-97.3, 30.1],
                    [-98.0, 30.1],
                    [-98.0, 29.5],
                  ],
                ],
              },
              properties: {
                hazard: 'CONVECTIVE',
                validTimeFrom: nowSec - 3600,
                validTimeTo: nowSec - 60, // expired
              },
            },
          ],
        },
      },
      airmet: {
        fetched: nowSec,
        data: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: {
                type: 'LineString',
                coordinates: [
                  [-98.0, 29.8],
                  [-97.0, 29.8],
                ],
              },
              properties: { hazard: 'FZL', validTime: nowSec },
            },
          ],
        },
      },
    };

    const res = getAdvisories(cache, nowMs);
    expect(res.unknownFeeds).toEqual([]);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].kind).toBe('SIGMET');
    expect(res.items[0].detail).toContain('CONVECTIVE SEV');
  });

  it('flags incomplete coverage when advisory feeds fail', () => {
    const nowMs = 1_700_000_000_000;
    const cache: WeatherCache = {
      sigmet: { fetched: 0, error: 'timeout' },
      airmet: { fetched: nowMs / 1000, data: { type: 'FeatureCollection', features: [] } },
    };
    const res = getAdvisories(cache, nowMs);
    expect(res.unknownFeeds).toEqual(['SIGMET']);
  });
});

describe('radar math & wind barbs', () => {
  it('builds sustained and gust feather descriptors accurately', () => {
    expect(buildBarbFeathers(5)).toEqual({
      feathers: [{ type: 'half', color: '#ffffff' }],
      insetSingleHalf: true,
    });
    expect(buildBarbFeathers(20, 35).feathers).toEqual([
      { type: 'full', color: '#ffffff' },
      { type: 'full', color: '#ffffff' },
      { type: 'full', color: '#ff4545' },
      { type: 'half', color: '#ff4545' },
    ]);
    expect(buildBarbFeathers(55).feathers).toEqual([
      { type: 'pennant', color: '#ffffff' },
      { type: 'half', color: '#ffffff' },
    ]);
  });

  it('projects 50R in gold and maps KT20/K3T5 airport IDs', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = nowMs / 1000;
    const cache: WeatherCache = {
      metar: {
        fetched: nowSec,
        data: [
          { icaoId: 'KT20', obsTime: nowSec - 300, fltCat: 'VFR', wdir: 180, wspd: 10 },
          { icaoId: 'K3T5', obsTime: nowSec - 300, fltCat: 'MVFR', wdir: 200, wspd: 12 },
        ],
      },
    };
    const proj = projectMap(8, 29.8503, -97.6724, 2, cache, nowMs);
    expect(proj.z).toBe(9);
    expect(proj.W).toBe(768);
    expect(proj.H).toBe(568);
    expect(proj.stations.find((s) => s.id === '50R')?.color).toBe('#ffdc83');
    expect(proj.stations.find((s) => s.id === 'T20')?.cat).toBe('VFR');
    expect(proj.stations.find((s) => s.id === '3T5')?.cat).toBe('MVFR');
  });
});

describe('mock scenarios & Roku input helper', () => {
  it('returns deterministic mock datasets for lifr, ifr, mvfr, gusty, storm and null otherwise', () => {
    const nowMs = 1_700_000_000_000;
    expect(getMockWeather('lifr', nowMs)?.metar?.data?.[0].fltCat).toBe('LIFR');
    expect(getMockWeather('IFR', nowMs)?.metar?.data?.[0].fltCat).toBe('IFR');
    expect(getMockWeather('mvfr', nowMs)?.metar?.data?.[0].fltCat).toBe('MVFR');
    expect(getMockWeather('vfr', nowMs)?.metar?.data?.[0].fltCat).toBe('VFR');
    expect(getMockWeather('calm', nowMs)?.metar?.data?.[0].wspd).toBe(0);
    expect(getMockWeather('gusty', nowMs)?.metar?.data?.[0].wgst).toBe(34);
    expect(getMockWeather('storm', nowMs)?.sigmet?.data?.features).toHaveLength(1);
    expect(getMockWeather('unknown', nowMs)).toBeNull();
  });

  it('normalizes Roku HDMI inputs consistently', () => {
    expect(normalizeRokuInput('HDMI1')).toBe('InputHDMI1');
    expect(normalizeRokuInput('hdmi 2')).toBe('InputHDMI2');
    expect(normalizeRokuInput('3')).toBe('InputHDMI3');
    expect(normalizeRokuInput('InputHDMI4')).toBe('InputHDMI4');
    expect(normalizeRokuInput('')).toBe('');
  });
});

describe('radar SIGMET projection', () => {
  it('extracts active SIGMETs (filtering expired/outlooks) and projects visible polygons', () => {
    const nowMs = 1_700_000_000_000;
    const storm = getMockWeather('storm', nowMs)!;
    const active = getActiveSigmets(storm, nowMs);
    expect(active).toHaveLength(1);
    expect(active[0].isConvective).toBe(true);
    expect(active[0].label).toContain('CONVECTIVE');
    expect(active[0].rings[0]).toHaveLength(5);

    const projected = projectSigmets(8, 29.8503, -97.6724, 600, 480, storm, nowMs);
    expect(projected).toHaveLength(1);
    expect(pointInRing(projected[0].labelX, projected[0].labelY, projected[0].rings[0])).toBe(true);

    // Off-screen SIGMET (far away) should be culled
    const farProjected = projectSigmets(8, 45.0, -70.0, 600, 480, storm, nowMs);
    expect(farProjected).toHaveLength(0);
  });
});
