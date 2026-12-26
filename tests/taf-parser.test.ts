import { describe, expect, it } from 'vitest';
import { loadForecastColumns } from '~/lib/aviation';
import { getTafConditionsAt, parseTafTimeline } from '~/lib/tafParser';
import type { WeatherCache } from '~/types/weather';

describe('tafParser', () => {
  it('resolves base, FM, BECMG, TEMPO, and ignores PROBxx groups', () => {
    const refMs = Date.parse('2026-12-26T01:00:00Z');
    const taf = [
      'TAF KDEN 260058Z 2601/2706 24012KT P6SM FEW060 SCT120',
      '  FM260400 22010KT 4SM BR BKN018',
      '  BECMG 2606/2608 26015KT',
      '  TEMPO 2607/2609 1 1/2SM -SN OVC008',
      '  PROB30 2610/2612 1/4SM FZFG VV002',
    ].join('\n');

    const timeline = parseTafTimeline(taf, refMs);
    expect(timeline).not.toBeNull();

    // Base period (02:00Z): P6SM, FEW/SCT -> no ceiling
    expect(getTafConditionsAt(timeline, Date.parse('2026-12-26T02:00:00Z'))).toEqual({
      ceilingFt: -1,
      visSm: 6.5,
      visLabel: '>6',
    });

    // FM260400 (05:00Z): 4SM BKN018
    expect(getTafConditionsAt(timeline, Date.parse('2026-12-26T05:00:00Z'))).toEqual({
      ceilingFt: 1800,
      visSm: 4,
    });

    // Wind-only BECMG keeps prevailing 4SM BKN018; TEMPO at 08:00Z lowers to 1.5SM OVC008
    expect(getTafConditionsAt(timeline, Date.parse('2026-12-26T06:00:00Z'))).toEqual({
      ceilingFt: 1800,
      visSm: 4,
    });
    expect(getTafConditionsAt(timeline, Date.parse('2026-12-26T08:00:00Z'))).toEqual({
      ceilingFt: 800,
      visSm: 1.5,
    });

    // PROB30 ignored (11:00Z remains prevailing 4SM BKN018)
    expect(getTafConditionsAt(timeline, Date.parse('2026-12-26T11:00:00Z'))).toEqual({
      ceilingFt: 1800,
      visSm: 4,
    });

    // Outside validity window returns null
    expect(getTafConditionsAt(timeline, Date.parse('2026-12-27T08:00:00Z'))).toBeNull();
  });

  it('fills missing NWS ceiling/visibility/category from TAF in loadForecastColumns', () => {
    const nowMs = Date.parse('2026-12-26T01:30:00Z');
    const data: WeatherCache = {
      grid: {
        fetched: nowMs / 1000,
        data: {
          timeZone: 'America/Denver',
          properties: {
            ceilingHeight: { values: [] },
            visibility: { values: [] },
            windSpeed: { values: [{ validTime: '2026-12-26T01:00:00+00:00/PT8H', value: 18.52 }] },
            windDirection: { values: [{ validTime: '2026-12-26T01:00:00+00:00/PT8H', value: 270 }] },
            temperature: { values: [{ validTime: '2026-12-26T01:00:00+00:00/PT8H', value: 4 }] },
          },
        },
      },
    };
    const taf =
      'TAF KDEN 260058Z 2601/2706 27010KT P6SM SCT060 FM260400 27010KT 2SM BR OVC009';

    const cols = loadForecastColumns(data, nowMs, 4, nowMs, [], 'America/Denver', taf)!;
    // 02:00Z -> VFR / None / >6
    expect(cols[0].usedTafFallback).toBe(true);
    expect(cols[0].cells[1]).toEqual({ text: 'VFR', className: 'vfr' });
    expect(cols[0].cells[2]).toEqual({ text: 'None', className: 'vfr' });
    expect(cols[0].cells[3]).toEqual({ text: '>6', className: 'vfr' });
    // 04:00Z -> IFR / 900 ft / 2.0
    expect(cols[2].cells[1]).toEqual({ text: 'IFR', className: 'ifr' });
    expect(cols[2].cells[2]).toEqual({ text: '900 ft', className: 'ifr' });
    expect(cols[2].cells[3]).toEqual({ text: '2.0', className: 'ifr' });
  });
});
