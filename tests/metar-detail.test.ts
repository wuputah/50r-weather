import { describe, expect, it } from 'vitest';
import {
  awcMetarJsonUrl,
  awcTafBboxUrl,
  awcTafUrl,
  isValidIcaoId,
  normalizeAwcMetarJson,
  parseTafCacheXml,
  selectNearestAwcTaf,
} from '~/server/metarDetail';
import {
  awcMetarJsonUrl as workerAwcMetarJsonUrl,
  awcTafBboxUrl as workerAwcTafBboxUrl,
  awcTafUrl as workerAwcTafUrl,
  isValidIcaoId as workerIsValidIcaoId,
  normalizeAwcMetarJson as workerNormalizeAwcMetarJson,
  parseTafCacheXml as workerParseTafCacheXml,
  selectNearestAwcTaf as workerSelectNearestAwcTaf,
  validateTafCacheEntries,
} from '../worker/src/metar';
import { resolveActiveTaf, resolveTafCandidates } from '~/lib/airportSearch';

describe('METAR detail validation & URL helpers', () => {
  it('validates 4-character alphanumeric ICAO IDs', () => {
    for (const fn of [isValidIcaoId, workerIsValidIcaoId]) {
      expect(fn('KDFW')).toBe(true);
      expect(fn(' kaus ')).toBe(true);
      expect(fn('KT20')).toBe(true);
      expect(fn('50R')).toBe(false);
      expect(fn('KDFW,KAUS')).toBe(false);
      expect(fn('BAD!')).toBe(false);
      expect(fn('')).toBe(false);
      expect(fn(null)).toBe(false);
    }

    expect(awcMetarJsonUrl(' kdfw ')).toBe(
      'https://aviationweather.gov/api/data/metar?ids=KDFW&format=json&hours=3'
    );
    expect(workerAwcMetarJsonUrl('kdfw')).toBe(awcMetarJsonUrl('KDFW'));

    expect(awcTafUrl(' kdfw ')).toBe('https://aviationweather.gov/api/data/taf?ids=KDFW');
    expect(workerAwcTafUrl('kdfw')).toBe(awcTafUrl('KDFW'));
  });

  it('orders unique ICAO candidates for TAF lookup with nearest METAR fallback', () => {
    expect(
      resolveTafCandidates(
        { id: 'KDFW', icaoId: 'KDFW', faaId: 'DFW', name: 'DFW', lat: 32.9, lon: -97.04 },
        'KDFW'
      )
    ).toEqual(['KDFW']);

    expect(
      resolveTafCandidates(
        { id: 'T82', faaId: 'T82', name: 'Gillespie County', lat: 30.24, lon: -98.91 },
        'KSAT'
      )
    ).toEqual(['KSAT', 'KT82']);

    expect(
      resolveTafCandidates(
        { id: '84R', icaoId: 'K84R', faaId: '84R', name: 'Smithville', lat: 30.03, lon: -97.17 },
        'KHYI'
      )
    ).toEqual(['K84R', 'KHYI']);
  });

  it('selects the closest valid TAF inside the bbox around a non-TAF airport', () => {
    const payload = [
      { icaoId: 'KCLL', lat: 30.5912, lon: -96.3631, rawTAF: 'TAF KCLL 252320Z ...' },
      { icaoId: 'KAUS', lat: 30.1831, lon: -97.6806, rawTAF: 'TAF KAUS 252320Z ...' },
      { icaoId: 'KEMPTY', lat: 30.03, lon: -97.17, rawTAF: '' }, // skipped
      { icaoId: 'KFAR', lat: 35.0, lon: -97.17, rawTAF: 'TAF KFAR ...' }, // > 150 NM
    ];

    expect(awcTafBboxUrl(30.0282, -97.167, 150)).toContain('https://aviationweather.gov/api/data/taf?bbox=');
    expect(workerAwcTafBboxUrl(30.0282, -97.167, 150)).toBe(awcTafBboxUrl(30.0282, -97.167, 150));

    for (const fn of [selectNearestAwcTaf, workerSelectNearestAwcTaf]) {
      const nearest = fn(payload, 30.0282, -97.167, 150);
      expect(nearest).not.toBeNull();
      expect(nearest?.icaoId).toBe('KAUS');
      expect(nearest?.text).toBe('TAF KAUS 252320Z ...');
      expect(nearest?.distanceNm).toBeGreaterThan(20);
      expect(nearest?.distanceNm).toBeLessThan(35);
      expect(fn(payload, 30.0282, -97.167, 5)).toBeNull();
      expect(fn([], 30.0282, -97.167, 150)).toBeNull();
    }
  });

  it('parses tafs.cache.xml, filters to US bounds, deduplicates newest issueTime, and resolves nearest TAF instantly', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><response><data num_results="4">
      <TAF><raw_text><![CDATA[TAF KAUS 252300Z OLD]]></raw_text><station_id>KAUS</station_id><issue_time>2026-12-25T23:00:00.000Z</issue_time><latitude>30.1831</latitude><longitude>-97.6806</longitude></TAF>
      <TAF><raw_text><![CDATA[TAF KAUS 252344Z NEW]]></raw_text><station_id>KAUS</station_id><issue_time>2026-12-25T23:44:00.000Z</issue_time><latitude>30.1831</latitude><longitude>-97.6806</longitude></TAF>
      <TAF><raw_text><![CDATA[TAF KCLL 252320Z ...]]></raw_text><station_id>KCLL</station_id><issue_time>2026-12-25T23:20:00.000Z</issue_time><latitude>30.5912</latitude><longitude>-96.3631</longitude></TAF>
      <TAF><raw_text><![CDATA[TAF EGLL 252300Z ...]]></raw_text><station_id>EGLL</station_id><issue_time>2026-12-25T23:00:00.000Z</issue_time><latitude>51.47</latitude><longitude>-0.45</longitude></TAF>
    </data></response>`;

    for (const fn of [parseTafCacheXml, workerParseTafCacheXml]) {
      const entries = fn(xml);
      expect(entries.map((e) => e.icaoId).sort()).toEqual(['KAUS', 'KCLL']);
      const kaus = entries.find((e) => e.icaoId === 'KAUS')!;
      expect(kaus.text).toBe('TAF KAUS 252344Z NEW');
      expect(kaus.issueTime).toBe(Math.floor(Date.parse('2026-12-25T23:44:00.000Z') / 1000));

      const exact = resolveActiveTaf(
        { id: 'KAUS', icaoId: 'KAUS', name: 'Austin', lat: 30.1831, lon: -97.6806 },
        entries
      );
      expect(exact).toEqual({
        icaoId: 'KAUS',
        text: 'TAF KAUS 252344Z NEW',
        distanceNm: 0,
        isBorrowed: false,
      });

      const borrowed = resolveActiveTaf(
        { id: '84R', icaoId: 'K84R', faaId: '84R', name: 'Smithville', lat: 30.0282, lon: -97.167 },
        entries
      );
      expect(borrowed?.icaoId).toBe('KAUS');
      expect(borrowed?.isBorrowed).toBe(true);
      expect(borrowed?.distanceNm).toBeGreaterThan(20);
      expect(borrowed?.distanceNm).toBeLessThan(35);

      expect(() => fn('<html>502 Bad Gateway</html>')).toThrow('Invalid TAF cache XML');
    }

    expect(() => validateTafCacheEntries([])).toThrow('min 200');
  });

  it('normalizes AWC JSON records, detects VRB wind, deduplicates, and sorts newest first', () => {
    const payload = [
      {
        icaoId: 'kdfw',
        obsTime: 1_798_235_580,
        lat: 32.8974,
        lon: -97.022,
        name: 'Dallas-Ft Worth Intl, TX, US',
        temp: 16.1,
        dewp: -8.3,
        altim: 1020.74,
        wdir: 0,
        wspd: 5,
        visib: '10+',
        wxString: null,
        clouds: [{ cover: 'sct', base: 25000 }],
        fltCat: 'VFR',
        rawOb: 'METAR KDFW 252153Z VRB05KT 10SM SCT250 16/M08 A3014',
      },
      // Duplicate of older obs should be ignored
      {
        icaoId: 'KDFW',
        obsTime: 1_798_235_580,
        temp: 99,
      },
      // Newer obs with millisecond obsTime and explicit VRB string
      {
        icaoId: 'KDFW',
        obsTime: 1_798_239_180_000,
        lat: 32.8974,
        lon: -97.022,
        name: 'Dallas-Ft Worth Intl, TX, US',
        temp: 15,
        dewp: -9.4,
        altim: 1020.4,
        wdir: 'VRB',
        wspd: 12,
        wgst: 20,
        visib: 1.5,
        wxString: 'BR',
        clouds: [{ cover: 'OVX', base: 300 }],
        fltCat: 'LIFR',
        rawOb: 'SPECI KDFW 252253Z VRB12G20KT 1.5SM BR OVX003 15/M09 A3013',
      },
      // Invalid entries skipped
      { icaoId: 'BAD', obsTime: 1_798_239_180 },
      { icaoId: 'KDFW', obsTime: null },
      null,
    ];

    for (const fn of [normalizeAwcMetarJson, workerNormalizeAwcMetarJson]) {
      const result = fn(payload);
      expect(result).toHaveLength(2);

      // Newest first
      expect(result[0].icaoId).toBe('KDFW');
      expect(result[0].obsTime).toBe(1_798_239_180);
      expect(result[0].wdir).toBe('VRB');
      expect(result[0].wspd).toBe(12);
      expect(result[0].wgst).toBe(20);
      expect(result[0].visib).toBe(1.5);
      expect(result[0].wxString).toBe('BR');
      expect(result[0].altim).toBe(1020.4);
      expect(result[0].clouds).toEqual([{ cover: 'OVX', base: 300 }]);
      expect(result[0].fltCat).toBe('LIFR');

      // Older obs detected VRB from rawOb & kept first duplicate & uppercased sky cover
      expect(result[1].obsTime).toBe(1_798_235_580);
      expect(result[1].temp).toBe(16.1);
      expect(result[1].altim).toBe(1020.7);
      expect(result[1].wdir).toBe('VRB');
      expect(result[1].clouds).toEqual([{ cover: 'SCT', base: 25000 }]);

      expect(fn([])).toEqual([]);
      expect(fn(null)).toEqual([]);
    }
  });
});
