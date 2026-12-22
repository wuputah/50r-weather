import { describe, expect, it, vi } from 'vitest';
import { getActiveSigmets, getActiveTfrs } from '../src/lib/advisories';
import {
  enrichTfrFeatureCollection,
  isValidTfrNotamId,
  parseTfrDetailXml,
} from '../worker/src/tfr';
import type { WeatherCache } from '../src/types/weather';

const SAMPLE_XML = `<XNOTAM-Update>
  <txtLocalName>260101-251231 SpaceX Brownsville Launch Site</txtLocalName>
  <dateIssued>2025-12-30T13:38:00</dateIssued>
  <dateEffective>2026-01-01T05:00:00</dateEffective>
  <dateExpire>2027-01-01T05:59:00</dateExpire>
  <valDistVerUpper>5000</valDistVerUpper>
  <uomDistVerUpper>FT</uomDistVerUpper>
  <codeDistVerUpper>HEI</codeDistVerUpper>
  <valDistVerLower>0</valDistVerLower>
  <uomDistVerLower>FT</uomDistVerLower>
  <codeDistVerLower>HEI</codeDistVerLower>
  <valRadiusArc>2.5</valRadiusArc>
  <uomRadiusArc>NM</uomRadiusArc>
</XNOTAM-Update>`;

describe('TFR detail parsing and validation', () => {
  it('validates FAA NOTAM ids strictly', () => {
    expect(isValidTfrNotamId('5/3679')).toBe(true);
    expect(isValidTfrNotamId('12/12345')).toBe(true);
    expect(isValidTfrNotamId('../etc/passwd')).toBe(false);
    expect(isValidTfrNotamId('5/3679&x=1')).toBe(false);
    expect(isValidTfrNotamId('')).toBe(false);
  });

  it('parses structured metadata from FAA detail XML', () => {
    expect(parseTfrDetailXml(SAMPLE_XML)).toEqual({
      localName: '260101-251231 SpaceX Brownsville Launch Site',
      issued: '2025-12-30T13:38:00Z',
      effective: '2026-01-01T05:00:00Z',
      expires: '2027-01-01T05:59:00Z',
      lowerAlt: 'SFC',
      upperAlt: "5,000' AGL",
      radiusNm: 2.5,
    });
  });

  it('enriches TX TFRs and reuses cached detail when unchanged', async () => {
    const fetchXml = vi.fn(async () => SAMPLE_XML);
    const fc = {
      type: 'FeatureCollection' as const,
      features: [
        {
          type: 'Feature' as const,
          id: 'V_TFR_LOC.5/3679',
          geometry: { type: 'Polygon', coordinates: [[[-97.2, 26], [-97.1, 26], [-97.1, 26.1], [-97.2, 26]]] },
          properties: {
            NOTAM_KEY: '5/3679-1-FDC-F',
            STATE: 'TX',
            LAST_MODIFICATION_DATETIME: '202512301338',
            LEGAL: 'SECURITY',
          },
        },
        {
          type: 'Feature' as const,
          id: 'V_TFR_LOC.6/5945',
          geometry: { type: 'Polygon', coordinates: [[[-81.8, 24.5], [-81.7, 24.5], [-81.7, 24.6], [-81.8, 24.5]]] },
          properties: {
            NOTAM_KEY: '6/5945-1-FDC-F',
            STATE: 'FL',
            LAST_MODIFICATION_DATETIME: '202609281952',
            LEGAL: 'SECURITY',
          },
        },
      ],
    };

    const first = await enrichTfrFeatureCollection(fc, null, fetchXml);
    expect(fetchXml).toHaveBeenCalledTimes(1);
    expect(first.features[0].properties?.upperAlt).toBe("5,000' AGL");
    expect(first.features[1].properties?.upperAlt).toBeUndefined();

    const second = await enrichTfrFeatureCollection(fc, first, fetchXml);
    expect(fetchXml).toHaveBeenCalledTimes(1);
    expect(second.features[0].properties?.localName).toBe(
      '260101-251231 SpaceX Brownsville Launch Site'
    );
  });

  it('exposes enriched TFR fields through getActiveTfrs', () => {
    const nowMs = Date.now();
    const cache: WeatherCache = {
      tfr: {
        fetched: nowMs / 1000,
        data: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              id: 'V_TFR_LOC.5/3679',
              geometry: {
                type: 'Polygon',
                coordinates: [[[-97.2, 26], [-97.1, 26], [-97.1, 26.1], [-97.2, 26]]],
              },
              properties: {
                NOTAM_KEY: '5/3679-1-FDC-F',
                STATE: 'TX',
                CNS_LOCATION_ID: 'ZHU',
                LEGAL: 'SECURITY',
                localName: 'SpaceX Brownsville',
                lowerAlt: 'SFC',
                upperAlt: "5,000' AGL",
                effective: '2026-01-01T05:00:00Z',
                expires: '2027-01-01T05:59:00Z',
                radiusNm: 2.5,
              },
            },
          ],
        },
      },
    };

    const active = getActiveTfrs(cache, nowMs);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      notamId: '5/3679',
      localName: 'SpaceX Brownsville',
      lowerAlt: 'SFC',
      upperAlt: "5,000' AGL",
      radiusNm: 2.5,
    });
  });

  it('extracts seriesId, tops, movement, office, and rawText for active SIGMETs', () => {
    const nowMs = Date.parse('2026-12-22T19:10:00.000Z');
    const cache: WeatherCache = {
      sigmet: {
        fetched: nowMs / 1000,
        data: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: {
                type: 'Polygon',
                coordinates: [[[-98, 30], [-97, 30], [-97, 31], [-98, 30]]],
              },
              properties: {
                icaoId: 'KKCI',
                airSigmetType: 'SIGMET',
                hazard: 'CONVECTIVE',
                seriesId: '10C',
                validTimeFrom: '2026-12-22T18:55:00.000Z',
                validTimeTo: '2026-12-22T19:55:00.000Z',
                altitudeHi1: 30000,
                altitudeLow1: null,
                movementDir: 260,
                movementSpd: 55,
                rawAirSigmet: 'CONVECTIVE SIGMET 10C\nAREA EMBD SEV TS.',
              },
            },
          ],
        },
      },
    };

    const active = getActiveSigmets(cache, nowMs);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      seriesId: '10C',
      office: 'KKCI',
      level: 'Tops FL300',
      movement: 'From 260° at 55 kt',
      rawText: 'CONVECTIVE SIGMET 10C\nAREA EMBD SEV TS.',
      isConvective: true,
    });
  });
});
