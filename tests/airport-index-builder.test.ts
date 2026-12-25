import { describe, expect, it } from 'vitest';
import {
  buildAirportsIndexFromCsv,
  parseCsvLine,
} from '../scripts/build-airports-index.mjs';

const CSV_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';

describe('airport index builder', () => {
  it('parses RFC-4180 CSV lines with quoted commas and escaped quotes', () => {
    expect(parseCsvLine('1,"San Marcos, ""Regional"" Airport",29.89,-97.86,')).toEqual([
      '1',
      'San Marcos, "Regional" Airport',
      '29.89',
      '-97.86',
      '',
    ]);
  });

  it('filters to active US airports, selects canonical IDs, appends state, and rounds coords/elev', () => {
    const csv = [
      CSV_HEADER,
      // 50R: local_code 50R, gps_code K50R, no icao_code
      '18868,"K50R","small_airport","Lockhart Municipal Airport",29.8502998,-97.6724014,532.4,"NA","US","US-TX","Lockhart","no",,,"K50R","50R",,,',
      // 84R
      '19104,"K84R","small_airport","Smithville Crawford Municipal Airport",30.028157,-97.167028,323,"NA","US","US-TX","Smithville","no",,,"K84R","84R",,,',
      // KHYI: 4-letter gps_code, no icao_code
      '20107,"KHYI","medium_airport","San Marcos Regional Airport",29.8927,-97.862999,597,"NA","US","US-TX","San Marcos","no",,,"KHYI","HYI",,,',
      // KAUS: scheduled large airport with icao_code
      '3386,"KAUS","large_airport","Austin Bergstrom International Airport",30.197535,-97.662015,542,"NA","US","US-TX","Austin","yes","KAUS","AUS","KAUS","AUS",,,',
      // KT20: no gps_code, local_code T20
      '21141,"KT20","small_airport","Roger M Dreyer Memorial Airport",29.52915,-97.464345,354,"NA","US","US-TX","Gonzales","no",,,,"T20",,,',
      // Excluded: heliport
      '6523,"00A","heliport","Total RF Heliport",40.070985,-74.933689,11,"NA","US","US-PA","Bensalem","no",,,"K00A","00A",,,',
      // Excluded: closed
      '9999,"KZZZ","closed","Old Field",30.0,-97.0,500,"NA","US","US-TX","Nowhere","no",,,"KZZZ","ZZZ",,,',
      // Excluded: non-US
      '1234,"EGLL","large_airport","London Heathrow",51.47,-0.4543,83,"EU","GB","GB-ENG","London","yes","EGLL","LHR","EGLL",,,,',
      // Included: seaplane_base with missing elevation
      '5555,"S01","seaplane_base","Lake Seaplane Base",47.6,-122.3,,"NA","US","US-WA","Seattle","no",,,"S01","S01",,,',
    ].join('\n');

    const result = buildAirportsIndexFromCsv(csv, '2026-12-25T23:00:00.000Z');
    expect(result.generatedAt).toBe('2026-12-25T23:00:00.000Z');
    expect(result.source).toBe('ourairports');
    expect(result.airports.map((a) => a.id)).toEqual([
      '50R',
      '84R',
      'KAUS',
      'KHYI',
      'S01',
      'T20',
    ]);

    const lockhart = result.airports.find((a) => a.id === '50R')!;
    expect(lockhart).toEqual({
      id: '50R',
      icaoId: 'K50R',
      faaId: '50R',
      name: 'Lockhart Municipal Airport, TX',
      lat: 29.8503,
      lon: -97.6724,
      elevFt: 532,
      priority: 5,
    });

    const kaus = result.airports.find((a) => a.id === 'KAUS')!;
    expect(kaus.priority).toBe(0);
    expect(kaus.icaoId).toBe('KAUS');
    expect(kaus.faaId).toBe('AUS');

    const khyi = result.airports.find((a) => a.id === 'KHYI')!;
    expect(khyi.priority).toBe(3);
    expect(khyi.icaoId).toBe('KHYI');
    expect(khyi.faaId).toBe('HYI');

    const t20 = result.airports.find((a) => a.id === 'T20')!;
    expect(t20.icaoId).toBe('KT20');
    expect(t20.faaId).toBe('T20');

    const seaplane = result.airports.find((a) => a.id === 'S01')!;
    expect(seaplane.elevFt).toBeUndefined();
    expect(seaplane.priority).toBe(6);
  });
});
