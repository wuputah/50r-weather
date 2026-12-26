import { describe, expect, it } from 'vitest';
import {
  buildAirportsIndexFromCsv,
  parseAwcMetarStationsJson,
  parseCsvLine,
  parseFaaClosedRunwaysCsv,
  parseFaaPublicAirportsCsv,
  parseRunwaysCsv,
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

  it('parses runways.csv, skips closed/helipad rows, sorts longest first, and attaches to airports', () => {
    const rwysCsv = [
      '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"',
      '1,18868,"K50R",4001,75,"ASP",1,0,"18",29.8558006,-97.6722031,532,182,,"36",29.8448009,-97.6725998,524,2,',
      '2,20107,"KHYI",5601,100,"ASP",1,0,"13",29.896999,-97.870003,593,132.9,,"31",29.8866,-97.857101,574,312.9,',
      '3,20107,"KHYI",6330,100,"ASP",1,0,"08",29.8918,-97.877098,588,87.8,,"26",29.8925,-97.857101,580,267.8,',
      // Closed runway skipped
      '4,3754,"KORD",10005,150,"ASP",1,1,"14L",42.0024,-87.9154,653,140,,"32R",41.9814,-87.8917,648,320,',
      // Open parallel runway kept
      '5,3754,"KORD",13000,150,"CON",1,0,"10L",41.969002,-87.931503,672,90,,"28R",41.969101,-87.883698,651,270,',
      // Helipad skipped
      '6,6523,"00A",80,80,"ASPH-G",1,0,"H1",,,,,,,,,,,',
      // Blank threshold coords/headings skipped (Number('') must not become 0)
      '7,6524,"00AL",2100,60,"TURF",0,0,"01",,,,,"19",,,,,',
      // Missing reciprocal heading derived from the other end (like KDFW 18L/36R)
      '8,3488,"KDFW",13401,150,"CON",1,0,"18L",32.915798,-97.050697,602,180,,"36R",32.879002,-97.050903,575,,',
    ].join('\n');

    const map = parseRunwaysCsv(rwysCsv);
    expect(map.has('00A')).toBe(false);
    expect(map.has('00AL')).toBe(false);
    expect(map.get('KDFW')?.[0]).toMatchObject({ le: '18L', leHdg: 180, he: '36R', heHdg: 0 });
    expect(map.get('KORD')).toHaveLength(1);
    expect(map.get('KORD')?.[0].le).toBe('10L');
    expect(map.get('KORD')?.[0].he).toBe('28R');

    const khyiRwys = map.get('KHYI')!;
    expect(khyiRwys).toHaveLength(2);
    // Longest first
    expect(khyiRwys[0].le).toBe('08');
    expect(khyiRwys[0].lengthFt).toBe(6330);
    expect(khyiRwys[1].le).toBe('13');

    const airportsCsv = [
      CSV_HEADER,
      '18868,"K50R","small_airport","Lockhart Municipal Airport",29.8503,-97.6724,532,"NA","US","US-TX","Lockhart","no",,,"K50R","50R",,,',
      '20107,"KHYI","medium_airport","San Marcos Regional Airport",29.8927,-97.863,597,"NA","US","US-TX","San Marcos","no",,,"KHYI","HYI",,,',
    ].join('\n');

    const built = buildAirportsIndexFromCsv(airportsCsv, '2026-12-25T23:00:00.000Z', map);
    expect(built.airports.find((a) => a.id === '50R')?.runwayPairs).toHaveLength(1);
    expect(built.airports.find((a) => a.id === 'KHYI')?.runwayPairs).toHaveLength(2);
  });

  it('filters indefinitely/permanently closed runways from FAA APT_RMK.csv remarks', () => {
    const rmkCsv = [
      '"EFF_DATE","SITE_NO","SITE_TYPE_CODE","STATE_CODE","ARPT_ID","CITY","COUNTRY_CODE","LEGACY_ELEMENT_NUMBER","TAB_NAME","REF_COL_NAME","ELEMENT","REF_COL_SEQ_NO","REMARK"',
      '"2026/12/24","23373.2","A","TX","EDC","AUSTIN","US","A30-16/34","RUNWAY","RWY_ID","16/34",1,"CLSD INDEFLY."',
      '"2026/12/24","24445.","A","TX","ORG","ORANGE","US","A30-13/31","RUNWAY","RWY_ID","13/31",1,"RWY 13/31 CLSD PERM."',
      // Partial length closure should NOT drop the whole runway
      '"2026/12/24","24500.","A","TX","PYX","PERRYTON","US","A31-04/22","RUNWAY","RWY_LEN","04/22",1,"SOUTH 1000 FT CLSD INDEFLY."',
      // Operational restriction containing CLSD should NOT drop the runway
      '"2026/12/24","23663.","A","TX","DFW","DALLAS-FORT WORTH","US","A30-13L/31R","RUNWAY","RWY_ID","13L/31R",1,"CLSD 0000-0600 TO NOISE ABATEMENT."',
      // Leading-zero normalization (6R/24L matches 06R/24L)
      '"2026/12/24","03800.8","A","GA","LHW","HINESVILLE","US","A30-06R/24L","RUNWAY","RWY_ID","6R/24L",1,"CLSD INDEFLY."',
    ].join('\n');

    const closed = parseFaaClosedRunwaysCsv(rmkCsv);
    expect(closed.get('EDC')?.has('16/34')).toBe(true);
    expect(closed.get('ORG')?.has('13/31')).toBe(true);
    expect(closed.get('LHW')?.has('06R/24L')).toBe(true);
    expect(closed.has('PYX')).toBe(false);
    expect(closed.has('DFW')).toBe(false);

    const rwysCsv = [
      '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"',
      '270861,45955,"KEDC",6025,100,"ASPH-G",1,0,"13",30.403601,-97.573502,620,131,600,"31",30.392599,-97.559097,597,311,',
      '270862,45955,"KEDC",1550,25,"ASPH-F",0,0,"16",30.3971,-97.5674,615,166,,"34",30.393,-97.5662,599,346,',
    ].join('\n');
    const airportsCsv = [
      CSV_HEADER,
      '45955,"KEDC","medium_airport","Austin Executive Airport",30.398,-97.5669,620,"NA","US","US-TX","Austin","no",,,"KEDC","EDC",,,',
    ].join('\n');

    const built = buildAirportsIndexFromCsv(
      airportsCsv,
      '2026-12-25T23:00:00.000Z',
      parseRunwaysCsv(rwysCsv),
      closed
    );
    const kedc = built.airports.find((a) => a.id === 'KEDC')!;
    expect(kedc.runwayPairs).toHaveLength(1);
    expect(kedc.runwayPairs?.[0].le).toBe('13');
    expect(kedc.runwayPairs?.[0].he).toBe('31');
  });

  it('parses FAA APT_BASE.csv public-use airports and marks only open PU fields', () => {
    const baseCsv = [
      '"SITE_TYPE_CODE","ARPT_ID","ICAO_ID","FACILITY_USE_CODE","ARPT_STATUS"',
      '"A","T82","","PU","O"',
      '"A","EDC","KEDC","PU","O"',
      '"A","XS09","","PR","O"',
      '"H","00TX","","PU","O"',
      '"A","ZZZ","","PU","CP"',
    ].join('\n');

    const pub = parseFaaPublicAirportsCsv(baseCsv);
    expect(pub.has('T82')).toBe(true);
    expect(pub.has('EDC')).toBe(true);
    expect(pub.has('KEDC')).toBe(true);
    expect(pub.has('XS09')).toBe(false);
    expect(pub.has('00TX')).toBe(false);
    expect(pub.has('ZZZ')).toBe(false);

    const airportsCsv = [
      CSV_HEADER,
      '23903,"KT82","small_airport","Gillespie County Airport",30.2433,-98.9092,1695,"NA","US","US-TX","Fredericksburg","no",,,,"T82",,,',
      '24415,"XS09","small_airport","Estates Airpark",30.5392,-95.4362,326,"NA","US","US-TX","New Waverly","no",,,,"XS09",,,',
    ].join('\n');
    const built = buildAirportsIndexFromCsv(
      airportsCsv,
      '2026-12-25T23:00:00.000Z',
      undefined,
      undefined,
      pub
    );
    expect(built.airports.find((a) => a.id === 'T82')?.publicUse).toBe(true);
    expect(built.airports.find((a) => a.id === 'XS09')?.publicUse).toBeUndefined();
  });

  it('marks hasMetar from AWC stations.cache.json siteType METAR entries', () => {
    const awcJson = JSON.stringify([
      { icaoId: 'KUUU', faaId: 'UUU', siteType: ['METAR'] },
      { icaoId: 'KHYI', faaId: 'HYI', siteType: ['METAR', 'TAF'] },
      { icaoId: 'XXXX', faaId: 'XXX', siteType: ['PIREP'] },
    ]);
    const metarIds = parseAwcMetarStationsJson(awcJson);
    expect(metarIds.has('KUUU')).toBe(true);
    expect(metarIds.has('UUU')).toBe(true);
    expect(metarIds.has('XXXX')).toBe(false);

    const airportsCsv = [
      CSV_HEADER,
      '20980,"KUUU","small_airport","Newport State Airport",41.5324,-71.2815,172,"NA","US","US-RI","Newport","no","KUUU","NPT","KUUU","UUU",,,',
      '18868,"K50R","small_airport","Lockhart Municipal Airport",29.8503,-97.6724,532,"NA","US","US-TX","Lockhart","no",,,"K50R","50R",,,',
    ].join('\n');
    const built = buildAirportsIndexFromCsv(
      airportsCsv,
      '2026-12-25T23:00:00.000Z',
      undefined,
      undefined,
      undefined,
      metarIds
    );
    expect(built.airports.find((a) => a.id === 'KUUU')?.hasMetar).toBe(true);
    expect(built.airports.find((a) => a.id === '50R')?.hasMetar).toBeUndefined();
  });
});
