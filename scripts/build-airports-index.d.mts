import type { AirportEntry } from '../src/config/station';

export const AIRPORTS_CSV_URL: string;
export const DEFAULT_OUTPUT_PATH: string;
export const ALLOWED_AIRPORT_TYPES: Set<string>;

export interface BuiltAirportsIndex {
  generatedAt: string;
  source: 'ourairports';
  airports: AirportEntry[];
}

export function parseCsvLine(line: string): string[];
export function buildAirportsIndexFromCsv(
  csvText: string,
  generatedAt?: string
): BuiltAirportsIndex;
