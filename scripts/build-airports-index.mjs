import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

export const AIRPORTS_CSV_URL =
  'https://davidmegginson.github.io/ourairports-data/airports.csv';
export const DEFAULT_OUTPUT_PATH = resolve(process.cwd(), 'data/airports-index.json');
export const ALLOWED_AIRPORT_TYPES = new Set([
  'large_airport',
  'medium_airport',
  'small_airport',
  'seaplane_base',
]);

const FOUR_LETTER_RE = /^[A-Z]{4}$/;
const US_K_ALNUM_RE = /^K(?=[A-Z0-9]{3}$)(?=.*\d)/;
const THREE_CHAR_ALNUM_DIGIT_RE = /^(?=[A-Z0-9]{3}$)(?=.*\d)/;
const VALID_CODE_RE = /^[A-Z0-9]{3,7}$/;

/**
 * Parses a single RFC-4180 CSV line (handles quoted commas and escaped `""` quotes).
 */
export function parseCsvLine(line) {
  const fields = [];
  let i = 0;
  const len = line.length;

  while (i <= len) {
    if (i === len) {
      fields.push('');
      break;
    }

    if (line.charCodeAt(i) === 34) {
      let value = '';
      let segStart = i + 1;
      i += 1;
      let closed = false;
      while (i < len) {
        if (line.charCodeAt(i) === 34) {
          if (i + 1 < len && line.charCodeAt(i + 1) === 34) {
            value += line.slice(segStart, i + 1);
            i += 2;
            segStart = i;
            continue;
          }
          value += line.slice(segStart, i);
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        value += line.slice(segStart);
      }
      fields.push(value);
      if (i < len && line.charCodeAt(i) === 44) {
        i += 1;
        continue;
      }
      break;
    }

    const comma = line.indexOf(',', i);
    if (comma === -1) {
      fields.push(line.slice(i));
      break;
    }
    fields.push(line.slice(i, comma));
    i = comma + 1;
  }

  return fields;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function cleanCode(raw) {
  const s = (raw || '').trim().toUpperCase();
  return VALID_CODE_RE.test(s) ? s : '';
}

function airportPriority(type, scheduledService) {
  const scheduled = scheduledService === 'yes';
  switch (type) {
    case 'large_airport':
      return scheduled ? 0 : 1;
    case 'medium_airport':
      return scheduled ? 2 : 3;
    case 'small_airport':
      return 5;
    case 'seaplane_base':
      return 6;
    default:
      return 9;
  }
}

/**
 * Converts OurAirports `airports.csv` text into a compact array of US AirportEntry objects.
 */
export function buildAirportsIndexFromCsv(csvText, generatedAt = new Date().toISOString()) {
  const lines = csvText.split(/\r?\n/);
  const headerLine = lines[0];
  if (!headerLine) {
    throw new Error('Invalid airports CSV: empty file');
  }

  const header = parseCsvLine(headerLine);
  const col = (name) => header.indexOf(name);
  const idxIdent = col('ident');
  const idxType = col('type');
  const idxName = col('name');
  const idxLat = col('latitude_deg');
  const idxLon = col('longitude_deg');
  const idxElev = col('elevation_ft');
  const idxCountry = col('iso_country');
  const idxRegion = col('iso_region');
  const idxScheduled = col('scheduled_service');
  const idxIcao = col('icao_code');
  const idxIata = col('iata_code');
  const idxGps = col('gps_code');
  const idxLocal = col('local_code');

  if (
    idxIdent < 0 ||
    idxType < 0 ||
    idxName < 0 ||
    idxLat < 0 ||
    idxLon < 0 ||
    idxCountry < 0
  ) {
    throw new Error('Invalid airports CSV: missing required columns');
  }

  const byId = new Map();

  for (let i = 1; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine) continue;

    const cols = parseCsvLine(rawLine);
    if (cols[idxCountry] !== 'US') continue;
    const type = (cols[idxType] || '').trim();
    if (!ALLOWED_AIRPORT_TYPES.has(type)) continue;

    const lat = Number(cols[idxLat]);
    const lon = Number(cols[idxLon]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const rawName = (cols[idxName] || '').trim();
    if (!rawName) continue;

    const ident = cleanCode(cols[idxIdent]);
    const icaoCode = idxIcao >= 0 ? cleanCode(cols[idxIcao]) : '';
    const iataCode = idxIata >= 0 ? cleanCode(cols[idxIata]) : '';
    const gpsCode = idxGps >= 0 ? cleanCode(cols[idxGps]) : '';
    const localCode = idxLocal >= 0 ? cleanCode(cols[idxLocal]) : '';

    const icaoId =
      icaoCode ||
      (FOUR_LETTER_RE.test(gpsCode) ? gpsCode : '') ||
      (FOUR_LETTER_RE.test(ident) ? ident : '') ||
      (US_K_ALNUM_RE.test(gpsCode) ? gpsCode : '') ||
      (US_K_ALNUM_RE.test(ident) ? ident : '');

    const faaId = localCode || iataCode || '';

    const id =
      icaoCode ||
      (THREE_CHAR_ALNUM_DIGIT_RE.test(localCode) ? localCode : '') ||
      (FOUR_LETTER_RE.test(gpsCode) ? gpsCode : '') ||
      localCode ||
      ident;
    if (!id) continue;

    const region = idxRegion >= 0 ? (cols[idxRegion] || '').trim().toUpperCase() : '';
    const state = region.startsWith('US-') && region.length === 5 ? region.slice(3) : '';
    const name = state && !rawName.toUpperCase().endsWith(`, ${state}`)
      ? `${rawName}, ${state}`
      : rawName;

    const elevRaw = idxElev >= 0 ? cols[idxElev] : '';
    const elevNum = elevRaw !== '' && elevRaw !== undefined ? Number(elevRaw) : NaN;
    const elevFt = Number.isFinite(elevNum) ? Math.round(elevNum) : undefined;

    const priority = airportPriority(
      type,
      idxScheduled >= 0 ? (cols[idxScheduled] || '').trim().toLowerCase() : ''
    );

    const entry = {
      id,
      ...(icaoId ? { icaoId } : {}),
      ...(faaId ? { faaId } : {}),
      name,
      lat: round4(lat),
      lon: round4(lon),
      ...(elevFt !== undefined ? { elevFt } : {}),
      priority,
    };

    const prev = byId.get(id);
    if (!prev || entry.priority < prev.priority) {
      byId.set(id, entry);
    }
  }

  const airports = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
  return {
    generatedAt,
    source: 'ourairports',
    airports,
  };
}

function parseArgs(argv) {
  let inputPath = null;
  let outputPath = DEFAULT_OUTPUT_PATH;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input' && argv[i + 1]) {
      inputPath = resolve(process.cwd(), argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      outputPath = resolve(process.cwd(), argv[++i]);
    }
  }
  return { inputPath, outputPath };
}

async function main() {
  const { inputPath, outputPath } = parseArgs(process.argv.slice(2));
  let csvText;
  if (inputPath) {
    csvText = await readFile(inputPath, 'utf8');
  } else {
    process.stdout.write(`Downloading ${AIRPORTS_CSV_URL} ...\n`);
    const res = await fetch(AIRPORTS_CSV_URL, {
      headers: { 'User-Agent': 'LFC-TV airport index builder' },
    });
    if (!res.ok) {
      throw new Error(`Failed to download airports.csv: HTTP ${res.status} ${res.statusText}`);
    }
    csvText = await res.text();
  }

  const payload = buildAirportsIndexFromCsv(csvText);
  const json = JSON.stringify(payload);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, json, 'utf8');

  const rawKb = (Buffer.byteLength(json, 'utf8') / 1024).toFixed(1);
  const gzKb = (gzipSync(json).byteLength / 1024).toFixed(1);
  process.stdout.write(
    `Wrote ${payload.airports.length.toLocaleString()} US airports to ${outputPath} (${rawKb} KB raw, ${gzKb} KB gzip)\n`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
