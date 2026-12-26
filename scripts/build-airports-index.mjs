import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

export const AIRPORTS_CSV_URL =
  'https://davidmegginson.github.io/ourairports-data/airports.csv';
export const RUNWAYS_CSV_URL =
  'https://davidmegginson.github.io/ourairports-data/runways.csv';
export const AWC_STATIONS_GZ_URL =
  'https://aviationweather.gov/data/cache/stations.cache.json.gz';
export const FAA_NASR_INDEX_URL =
  'https://www.faa.gov/air_traffic/flight_info/aeronav/aero_data/NASR_Subscription/';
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
const VALID_RUNWAY_IDENT_RE = /^(?:0?[1-9]|[12]\d|3[0-6])[LCR]?$/;
const MAX_RUNWAYS_PER_AIRPORT = 10;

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

function round5(n) {
  return Math.round(n * 100000) / 100000;
}

function round1(n) {
  return Math.round(n * 10) / 10;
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

function parseFiniteNumber(raw) {
  if (raw === undefined || raw === null) return NaN;
  const trimmed = String(raw).trim();
  if (!trimmed) return NaN;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Parses OurAirports `runways.csv` into a Map of `airport_ident -> AirportRunwayPair[]`,
 * keeping open numeric runways with valid true headings and distinct threshold coordinates.
 */
export function parseRunwaysCsv(runwaysCsvText) {
  const lines = runwaysCsvText.split(/\r?\n/);
  const headerLine = lines[0];
  if (!headerLine) {
    throw new Error('Invalid runways CSV: empty file');
  }

  const header = parseCsvLine(headerLine);
  const col = (name) => header.indexOf(name);
  const idxIdent = col('airport_ident');
  const idxLen = col('length_ft');
  const idxClosed = col('closed');
  const idxLeIdent = col('le_ident');
  const idxLeLat = col('le_latitude_deg');
  const idxLeLon = col('le_longitude_deg');
  const idxLeHdg = col('le_heading_degT');
  const idxHeIdent = col('he_ident');
  const idxHeLat = col('he_latitude_deg');
  const idxHeLon = col('he_longitude_deg');
  const idxHeHdg = col('he_heading_degT');

  if (
    idxIdent < 0 ||
    idxClosed < 0 ||
    idxLeIdent < 0 ||
    idxLeLat < 0 ||
    idxLeLon < 0 ||
    idxLeHdg < 0 ||
    idxHeIdent < 0 ||
    idxHeLat < 0 ||
    idxHeLon < 0 ||
    idxHeHdg < 0
  ) {
    throw new Error('Invalid runways CSV: missing required columns');
  }

  const byIdent = new Map();

  for (let i = 1; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine) continue;

    const cols = parseCsvLine(rawLine);
    if ((cols[idxClosed] || '').trim() === '1') continue;

    const airportIdent = (cols[idxIdent] || '').trim().toUpperCase();
    if (!airportIdent) continue;

    const le = (cols[idxLeIdent] || '').trim().toUpperCase();
    const he = (cols[idxHeIdent] || '').trim().toUpperCase();
    if (!VALID_RUNWAY_IDENT_RE.test(le) || !VALID_RUNWAY_IDENT_RE.test(he)) continue;

    const leLat = parseFiniteNumber(cols[idxLeLat]);
    const leLon = parseFiniteNumber(cols[idxLeLon]);
    const rawLeHdg = parseFiniteNumber(cols[idxLeHdg]);
    const heLat = parseFiniteNumber(cols[idxHeLat]);
    const heLon = parseFiniteNumber(cols[idxHeLon]);
    const rawHeHdg = parseFiniteNumber(cols[idxHeHdg]);
    if (
      !Number.isFinite(leLat) ||
      !Number.isFinite(leLon) ||
      !Number.isFinite(heLat) ||
      !Number.isFinite(heLon)
    ) {
      continue;
    }
    const leHdg = Number.isFinite(rawLeHdg)
      ? rawLeHdg
      : Number.isFinite(rawHeHdg)
        ? (rawHeHdg + 180) % 360
        : NaN;
    const heHdg = Number.isFinite(rawHeHdg)
      ? rawHeHdg
      : Number.isFinite(rawLeHdg)
        ? (rawLeHdg + 180) % 360
        : NaN;
    if (!Number.isFinite(leHdg) || !Number.isFinite(heHdg)) {
      continue;
    }
    if (Math.hypot(heLat - leLat, heLon - leLon) <= 1e-4) {
      continue;
    }

    const lenRaw = idxLen >= 0 ? cols[idxLen] : '';
    const lenNum = lenRaw !== '' && lenRaw !== undefined ? Number(lenRaw) : NaN;
    const lengthFt = Number.isFinite(lenNum) && lenNum > 0 ? Math.round(lenNum) : undefined;

    const pair = {
      le,
      leLat: round5(leLat),
      leLon: round5(leLon),
      leHdg: round1(leHdg),
      he,
      heLat: round5(heLat),
      heLon: round5(heLon),
      heHdg: round1(heHdg),
      ...(lengthFt !== undefined ? { lengthFt } : {}),
    };

    let list = byIdent.get(airportIdent);
    if (!list) {
      list = [];
      byIdent.set(airportIdent, list);
    }
    list.push(pair);
  }

  for (const [ident, list] of byIdent) {
    list.sort((a, b) => (b.lengthFt ?? 0) - (a.lengthFt ?? 0));
    if (list.length > MAX_RUNWAYS_PER_AIRPORT) {
      byIdent.set(ident, list.slice(0, MAX_RUNWAYS_PER_AIRPORT));
    }
  }

  return byIdent;
}

const PERM_CLOSED_REMARK_RE =
  /\b(?:CLSD|CLOSED)\s+(?:INDEFLY|INDEFINITELY|PERM(?:ANENTLY)?)\b|\b(?:PERM(?:ANENTLY)?|INDEFLY|INDEFINITELY)\s+(?:CLSD|CLOSED)\b/i;
const PARTIAL_CLOSURE_REMARK_RE = /\b(?:EXCEPT|PORTION|FT\s+(?:OF|CLSD|CLOSED))\b/i;

function normalizeRunwayEndIdent(raw) {
  const clean = (raw || '').trim().toUpperCase();
  const match = clean.match(/^(\d{1,2})([LCR]?)$/);
  if (!match) return clean;
  return `${match[1].padStart(2, '0')}${match[2]}`;
}

export function runwayPairKey(le, he) {
  const a = normalizeRunwayEndIdent(le);
  const b = normalizeRunwayEndIdent(he);
  return a <= b ? `${a}/${b}` : `${b}/${a}`;
}

/**
 * Parses FAA NASR `APT_RMK.csv` and returns a Map of `ARPT_ID -> Set<canonicalPairKey>`
 * for runways marked indefinitely or permanently closed (`CLSD INDEFLY`, `CLSD PERM`, etc.).
 */
export function parseFaaClosedRunwaysCsv(rmkCsvText) {
  const lines = rmkCsvText.split(/\r?\n/);
  const headerLine = lines[0];
  if (!headerLine) {
    throw new Error('Invalid APT_RMK CSV: empty file');
  }

  const header = parseCsvLine(headerLine);
  const col = (name) => header.indexOf(name);
  const idxArptId = col('ARPT_ID');
  const idxTab = col('TAB_NAME');
  const idxRefCol = col('REF_COL_NAME');
  const idxElement = col('ELEMENT');
  const idxRemark = col('REMARK');
  if (idxArptId < 0 || idxTab < 0 || idxRefCol < 0 || idxElement < 0 || idxRemark < 0) {
    throw new Error('Invalid APT_RMK CSV: missing required columns');
  }

  const closedByArpt = new Map();
  for (let i = 1; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine) continue;
    // Fast pre-filter before full CSV parsing
    if (!rawLine.includes('"RUNWAY"') || !/(?:CLSD|CLOSED)/i.test(rawLine)) continue;

    const cols = parseCsvLine(rawLine);
    if ((cols[idxTab] || '').trim().toUpperCase() !== 'RUNWAY') continue;
    if ((cols[idxRefCol] || '').trim().toUpperCase() !== 'RWY_ID') continue;

    const remark = (cols[idxRemark] || '').trim();
    if (!PERM_CLOSED_REMARK_RE.test(remark) || PARTIAL_CLOSURE_REMARK_RE.test(remark)) continue;

    const arptId = (cols[idxArptId] || '').trim().toUpperCase();
    const element = (cols[idxElement] || '').trim().toUpperCase();
    const parts = element.split('/');
    if (!arptId || parts.length !== 2) continue;

    const key = runwayPairKey(parts[0], parts[1]);
    let set = closedByArpt.get(arptId);
    if (!set) {
      set = new Set();
      closedByArpt.set(arptId, set);
    }
    set.add(key);
  }

  return closedByArpt;
}

/**
 * Parses FAA NASR `APT_BASE.csv` and returns a Set of uppercase airport IDs
 * (`ARPT_ID` and `ICAO_ID` when present) for operational, public-use airports
 * (`SITE_TYPE_CODE === 'A'`, `ARPT_STATUS === 'O'`, `FACILITY_USE_CODE === 'PU'`).
 */
export function parseFaaPublicAirportsCsv(baseCsvText) {
  const lines = baseCsvText.split(/\r?\n/);
  const headerLine = lines[0];
  if (!headerLine) {
    throw new Error('Invalid APT_BASE CSV: empty file');
  }

  const header = parseCsvLine(headerLine);
  const col = (name) => header.indexOf(name);
  const idxSiteType = col('SITE_TYPE_CODE');
  const idxArptId = col('ARPT_ID');
  const idxIcao = col('ICAO_ID');
  const idxUse = col('FACILITY_USE_CODE');
  const idxStatus = col('ARPT_STATUS');
  if (idxSiteType < 0 || idxArptId < 0 || idxUse < 0 || idxStatus < 0) {
    throw new Error('Invalid APT_BASE CSV: missing required columns');
  }

  const publicIds = new Set();
  for (let i = 1; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine) continue;
    if (!rawLine.includes('"PU"')) continue;

    const cols = parseCsvLine(rawLine);
    if ((cols[idxSiteType] || '').trim().toUpperCase() !== 'A') continue;
    if ((cols[idxStatus] || '').trim().toUpperCase() !== 'O') continue;
    if ((cols[idxUse] || '').trim().toUpperCase() !== 'PU') continue;

    const arptId = (cols[idxArptId] || '').trim().toUpperCase();
    const icaoId = idxIcao >= 0 ? (cols[idxIcao] || '').trim().toUpperCase() : '';
    if (arptId) publicIds.add(arptId);
    if (icaoId) publicIds.add(icaoId);
  }
  return publicIds;
}

async function fetchFaaNasrData() {
  const indexRes = await fetch(FAA_NASR_INDEX_URL, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!indexRes.ok) {
    throw new Error(`HTTP ${indexRes.status} fetching FAA NASR index`);
  }
  const indexHtml = await indexRes.text();
  const todayIso = new Date().toISOString().slice(0, 10);
  const cycles = [...indexHtml.matchAll(/NASR_Subscription\/(\d{4}-\d{2}-\d{2})/g)]
    .map((m) => m[1])
    .filter((d) => d <= todayIso)
    .sort()
    .reverse();
  const activeCycle = cycles[0];
  if (!activeCycle) {
    throw new Error('Could not find active FAA NASR cycle link');
  }

  const cycleRes = await fetch(`${FAA_NASR_INDEX_URL}${activeCycle}`, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!cycleRes.ok) {
    throw new Error(`HTTP ${cycleRes.status} fetching FAA NASR cycle ${activeCycle}`);
  }
  const cycleHtml = await cycleRes.text();
  const zipUrl = cycleHtml.match(
    /https:\/\/nfdc\.faa\.gov\/webContent\/28DaySub\/[^"'<>\s]+APT_CSV\.zip/
  )?.[0];
  if (!zipUrl) {
    throw new Error(`Could not find APT_CSV.zip URL for cycle ${activeCycle}`);
  }

  process.stdout.write(`Downloading ${zipUrl} (FAA remarks + public-use status) ...\n`);
  const zipRes = await fetch(zipUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!zipRes.ok) {
    throw new Error(`HTTP ${zipRes.status} downloading ${zipUrl}`);
  }

  const dir = await mkdtemp(join(tmpdir(), 'lfc-tv-nasr-'));
  const zipPath = join(dir, 'APT_CSV.zip');
  try {
    await writeFile(zipPath, Buffer.from(await zipRes.arrayBuffer()));
    const rmkCsvText = execFileSync('unzip', ['-p', zipPath, 'APT_RMK.csv'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const baseCsvText = execFileSync('unzip', ['-p', zipPath, 'APT_BASE.csv'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return {
      closedRunwaysByArptId: parseFaaClosedRunwaysCsv(rmkCsvText),
      publicAirportIds: parseFaaPublicAirportsCsv(baseCsvText),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Parses AWC `stations.cache.json` and returns a Set of uppercase ICAO/FAA IDs
 * for stations whose `siteType` includes `METAR`.
 */
export function parseAwcMetarStationsJson(jsonText) {
  const rows = JSON.parse(jsonText);
  if (!Array.isArray(rows)) {
    throw new Error('Invalid AWC stations JSON: expected array');
  }
  const metarIds = new Set();
  for (const row of rows) {
    if (!row || !Array.isArray(row.siteType) || !row.siteType.includes('METAR')) continue;
    const icao = typeof row.icaoId === 'string' ? row.icaoId.trim().toUpperCase() : '';
    const faa = typeof row.faaId === 'string' ? row.faaId.trim().toUpperCase() : '';
    if (icao) metarIds.add(icao);
    if (faa) metarIds.add(faa);
  }
  return metarIds;
}

async function fetchAwcMetarStationIds() {
  process.stdout.write(`Downloading ${AWC_STATIONS_GZ_URL} (METAR station list) ...\n`);
  const res = await fetch(AWC_STATIONS_GZ_URL, {
    headers: { 'User-Agent': 'LFC-TV airport index builder' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${AWC_STATIONS_GZ_URL}`);
  }
  const rawBuf = Buffer.from(await res.arrayBuffer());
  const text =
    rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b
      ? gunzipSync(rawBuf).toString('utf8')
      : rawBuf.toString('utf8');
  return parseAwcMetarStationsJson(text);
}

/**
 * Converts OurAirports `airports.csv` (and optional `runways.csv`, FAA closed-runway remarks,
 * FAA public-use IDs, and AWC METAR station IDs) into a compact array of US AirportEntry objects.
 */
export function buildAirportsIndexFromCsv(
  csvText,
  generatedAt = new Date().toISOString(),
  runwaysByIdent,
  closedRunwaysByArptId,
  publicAirportIds,
  metarStationIds
) {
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
    const name =
      state && !rawName.toUpperCase().endsWith(`, ${state}`) ? `${rawName}, ${state}` : rawName;

    const elevRaw = idxElev >= 0 ? cols[idxElev] : '';
    const elevNum = elevRaw !== '' && elevRaw !== undefined ? Number(elevRaw) : NaN;
    const elevFt = Number.isFinite(elevNum) ? Math.round(elevNum) : undefined;

    const priority = airportPriority(
      type,
      idxScheduled >= 0 ? (cols[idxScheduled] || '').trim().toLowerCase() : ''
    );

    const rawRunwayPairs = runwaysByIdent
      ? runwaysByIdent.get(ident) ||
        runwaysByIdent.get(icaoId) ||
        runwaysByIdent.get(id) ||
        undefined
      : undefined;

    const closedSet = closedRunwaysByArptId
      ? closedRunwaysByArptId.get(faaId) ||
        closedRunwaysByArptId.get(id) ||
        closedRunwaysByArptId.get(icaoId) ||
        (icaoId.startsWith('K') ? closedRunwaysByArptId.get(icaoId.slice(1)) : undefined)
      : undefined;

    const runwayPairs =
      rawRunwayPairs && closedSet
        ? rawRunwayPairs.filter((p) => !closedSet.has(runwayPairKey(p.le, p.he)))
        : rawRunwayPairs;

    const isPublicUse = publicAirportIds
      ? publicAirportIds.has(faaId) ||
        publicAirportIds.has(id) ||
        (icaoId ? publicAirportIds.has(icaoId) : false) ||
        (icaoId.startsWith('K') && publicAirportIds.has(icaoId.slice(1)))
      : false;

    const hasMetarStation = metarStationIds
      ? (icaoId ? metarStationIds.has(icaoId) : false) ||
        metarStationIds.has(id) ||
        (faaId ? metarStationIds.has(faaId) : false) ||
        (icaoId.startsWith('K') && metarStationIds.has(icaoId.slice(1)))
      : false;

    const entry = {
      id,
      ...(icaoId ? { icaoId } : {}),
      ...(faaId ? { faaId } : {}),
      name,
      lat: round4(lat),
      lon: round4(lon),
      ...(elevFt !== undefined ? { elevFt } : {}),
      priority,
      ...(hasMetarStation ? { hasMetar: true } : {}),
      ...(isPublicUse ? { publicUse: true } : {}),
      ...(runwayPairs?.length ? { runwayPairs } : {}),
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
  let runwaysPath = null;
  let faaRemarksPath = null;
  let faaBasePath = null;
  let awcStationsPath = null;
  let skipRunways = false;
  let skipFaaRemarks = false;
  let skipAwcStations = false;
  let outputPath = DEFAULT_OUTPUT_PATH;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input' && argv[i + 1]) {
      inputPath = resolve(process.cwd(), argv[++i]);
    } else if (arg === '--runways' && argv[i + 1]) {
      runwaysPath = resolve(process.cwd(), argv[++i]);
    } else if (arg === '--faa-remarks' && argv[i + 1]) {
      faaRemarksPath = resolve(process.cwd(), argv[++i]);
    } else if (arg === '--faa-base' && argv[i + 1]) {
      faaBasePath = resolve(process.cwd(), argv[++i]);
    } else if (arg === '--awc-stations' && argv[i + 1]) {
      awcStationsPath = resolve(process.cwd(), argv[++i]);
    } else if (arg === '--no-runways') {
      skipRunways = true;
    } else if (arg === '--no-faa-remarks') {
      skipFaaRemarks = true;
    } else if (arg === '--no-awc-stations') {
      skipAwcStations = true;
    } else if (arg === '--out' && argv[i + 1]) {
      outputPath = resolve(process.cwd(), argv[++i]);
    }
  }
  return {
    inputPath,
    runwaysPath,
    faaRemarksPath,
    faaBasePath,
    awcStationsPath,
    skipRunways,
    skipFaaRemarks,
    skipAwcStations,
    outputPath,
  };
}

async function main() {
  const {
    inputPath,
    runwaysPath,
    faaRemarksPath,
    faaBasePath,
    awcStationsPath,
    skipRunways,
    skipFaaRemarks,
    skipAwcStations,
    outputPath,
  } = parseArgs(process.argv.slice(2));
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

  let runwaysByIdent;
  if (!skipRunways) {
    let runwaysCsvText;
    if (runwaysPath) {
      runwaysCsvText = await readFile(runwaysPath, 'utf8');
    } else {
      process.stdout.write(`Downloading ${RUNWAYS_CSV_URL} ...\n`);
      const res = await fetch(RUNWAYS_CSV_URL, {
        headers: { 'User-Agent': 'LFC-TV airport index builder' },
      });
      if (!res.ok) {
        throw new Error(`Failed to download runways.csv: HTTP ${res.status} ${res.statusText}`);
      }
      runwaysCsvText = await res.text();
    }
    runwaysByIdent = parseRunwaysCsv(runwaysCsvText);
  }

  let closedRunwaysByArptId;
  let publicAirportIds;
  if (!skipFaaRemarks) {
    if (faaRemarksPath) {
      closedRunwaysByArptId = parseFaaClosedRunwaysCsv(await readFile(faaRemarksPath, 'utf8'));
    }
    if (faaBasePath) {
      publicAirportIds = parseFaaPublicAirportsCsv(await readFile(faaBasePath, 'utf8'));
    }
    if (!faaRemarksPath || !faaBasePath) {
      try {
        const nasr = await fetchFaaNasrData();
        if (!faaRemarksPath) closedRunwaysByArptId = nasr.closedRunwaysByArptId;
        if (!faaBasePath) publicAirportIds = nasr.publicAirportIds;
      } catch (err) {
        process.stderr.write(
          `Warning: skipping FAA NASR enrichment (${err instanceof Error ? err.message : String(err)})\n`
        );
      }
    }
  }

  let metarStationIds;
  if (!skipAwcStations) {
    if (awcStationsPath) {
      metarStationIds = parseAwcMetarStationsJson(await readFile(awcStationsPath, 'utf8'));
    } else {
      try {
        metarStationIds = await fetchAwcMetarStationIds();
      } catch (err) {
        process.stderr.write(
          `Warning: skipping AWC METAR station list (${err instanceof Error ? err.message : String(err)})\n`
        );
      }
    }
  }

  const payload = buildAirportsIndexFromCsv(
    csvText,
    undefined,
    runwaysByIdent,
    closedRunwaysByArptId,
    publicAirportIds,
    metarStationIds
  );
  const withRunways = payload.airports.filter((a) => a.runwayPairs?.length).length;
  const publicCount = payload.airports.filter((a) => a.publicUse).length;
  const metarCount = payload.airports.filter((a) => a.hasMetar).length;
  const json = JSON.stringify(payload);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, json, 'utf8');

  const rawKb = (Buffer.byteLength(json, 'utf8') / 1024).toFixed(1);
  const gzKb = (gzipSync(json).byteLength / 1024).toFixed(1);
  process.stdout.write(
    `Wrote ${payload.airports.length.toLocaleString()} US airports (${publicCount.toLocaleString()} public-use, ${metarCount.toLocaleString()} METAR, ${withRunways.toLocaleString()} with runway geometry) to ${outputPath} (${rawKb} KB raw, ${gzKb} KB gzip)\n`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
