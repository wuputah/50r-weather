import type { AirportEntry, AirportRunwayPair } from '../src/config/station';

export const AIRPORTS_CSV_URL: string;
export const RUNWAYS_CSV_URL: string;
export const FAA_NASR_INDEX_URL: string;
export const AWC_STATIONS_GZ_URL: string;
export const DEFAULT_OUTPUT_PATH: string;
export const ALLOWED_AIRPORT_TYPES: Set<string>;

export interface BuiltAirportsIndex {
  generatedAt: string;
  source: 'ourairports';
  airports: AirportEntry[];
}

export function parseCsvLine(line: string): string[];
export function runwayPairKey(le: string, he: string): string;
export function parseRunwaysCsv(runwaysCsvText: string): Map<string, AirportRunwayPair[]>;
export function parseFaaClosedRunwaysCsv(rmkCsvText: string): Map<string, Set<string>>;
export function parseFaaPublicAirportsCsv(baseCsvText: string): Set<string>;
export function parseAwcMetarStationsJson(jsonText: string): Set<string>;
export function buildAirportsIndexFromCsv(
  csvText: string,
  generatedAt?: string,
  runwaysByIdent?: Map<string, AirportRunwayPair[]>,
  closedRunwaysByArptId?: Map<string, Set<string>>,
  publicAirportIds?: Set<string>,
  metarStationIds?: Set<string>
): BuiltAirportsIndex;
