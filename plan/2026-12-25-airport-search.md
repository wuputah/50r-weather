# Airport Search & Temporary Station View Plan

**Date:** 2026-12-25  
**Status:** Planned  
**Scope:** Add ICAO / airport-name search backed by a unified `activeAirport` model (defaulting to `50R`), with a static US airport index on R2, manual reset, and automatic inactivity return to `50R`.

---

## 1. Design Principle & Requirements

### Core Design Principle: One Unified `activeAirport` Pipeline
Treat the home airport (`50R`) identically to any searched airport: **`activeAirport` defaults to `HOME_AIRPORT` (`50R`)**, and switching airports simply updates `activeAirport`. Header rendering, METAR lookup (exact or nearest), elevation / density altitude, solar times, 50 NM advisories, radar centering, range rings, decluttering, and forced label placement all read from `activeAirport` with **no `if (50R)` branches**.

**Intentional home-only exceptions (for now):**
1. **Runway wind cards / diagram** (`RUNWAY_ENDS` 18/36) — shown only when `activeAirport.runways` is defined (populated on `HOME_AIRPORT` for now; can be extended to other airports later).
2. **Pinned `84R` marker** — shown only when `activeAirport` is `HOME_AIRPORT` (via `pinnedNeighbors` or `hideStationIds`, removable later).
3. **ADS-B Traffic** — disabled and hidden for any airport other than `HOME_AIRPORT` (no arbitrary ADS-B locations for now).
4. **Forecast, Winds Aloft & TAF (Phase 2)** — still anchored to `50R` / `KAUS` until Phase 2 parameterizes them by `activeAirport`.

### Functional Requirements
1. Search airports by **ICAO / FAA identifier** or **airport name**.
2. Selecting any airport sets `activeAirport` and drives the entire view through the same pipeline:
   - Displays the **METAR from that airport**, or if unavailable, the **nearest reporting METAR station**.
   - **Centers the radar map** and auto-fits zoom to the active ring radius.
   - **Centers the 25 / 50 / 100 NM range rings** on `activeAirport.lat` / `.lon`.
   - **Hides `84R`** and **disables/hides ADS-B Traffic** when `activeAirport.id !== HOME_AIRPORT.id`.
   - Updates the **header** to show `activeAirport.id`, `activeAirport.name`, and `activeAirport.elevFt` (when known).
3. Include a **Reset / Return button** next to the search box to immediately set `activeAirport` back to `HOME_AIRPORT` (`50R`).
4. After **inactivity** (existing 5-minute `IDLE_RESET_TIMEOUT_MS`), automatically reset `activeAirport` back to `HOME_AIRPORT` (`50R`).

---

## 2. Current Architecture & Key Gaps

| Area | Current Behavior | File(s) |
| --- | --- | --- |
| Home field config | Hardcoded constants (`FIELD_ID`, `FIELD_NAME`, `FIELD_ELEV_FT`, `FIELD_LAT`, `FIELD_LON`, `RUNWAY_ENDS`, `RADAR_AIRPORTS`, `NO_METAR_AIRPORT_NAMES`, `PRIMARY_METAR_PRIORITY`). | `src/config/station.ts` |
| Header | Always renders `{FIELD_ID} · {FIELD_NAME}` and `· {FIELD_ELEV_FT}' MSL`. `#controls` starts hidden (`opacity: 0` until `header:hover`) and is hidden on mobile. | `src/components/HeaderBar.tsx`, `src/styles/app.css` |
| Local & CONUS METARs | `weather.json` stores full METARs within 150 NM of `50R`. `metars-conus.json` stores ~1,500–2,000+ CONUS METARs **in compact form** (missing `temp`, `dewp`, `altim`, `visib`, `wxString`, `clouds`). Neither includes non-METAR fields like `50R` or `84R`. | `worker/src/metar.ts`, `src/server/weatherCache.ts` |
| Primary METAR selection | `selectPrimaryMetar()` iterates `PRIMARY_METAR_PRIORITY` (`['KHYI', 'KAUS', 'KBAZ']`) and filters out obs older than 90 min (`5400s`). | `src/lib/aviation.ts` |
| Radar stations & rings | `buildProjectedStations()` always injects all `RADAR_AIRPORTS` (including `50R` and `84R`). `drawRadarScene()` anchors range rings to `RADAR_AIRPORTS[0]` (`50R`). `layoutStationLabels()` has a hardcoded `s.id === '50R'` fallback. | `src/lib/radarMath.ts`, `src/lib/radarRenderer.ts` |
| Radar camera & idle reset | `RadarPanel` hardcodes `FIELD_LAT`/`FIELD_LON` in initial camera, `resetHome()`, `syncViewportSize()`, layer-switch zoom, and the 5-minute `IDLE_RESET_TIMEOUT_MS` handler. | `src/components/RadarPanel.tsx` |
| Field-specific widgets | `TopMetricsGrid` uses `RUNWAY_ENDS` (18/36) and `FIELD_ELEV_FT` (density alt); `solar.ts` uses `FIELD_LAT`/`FIELD_LON`/`LOCAL_TIMEZONE`; `advisories.ts` uses `FIELD_LAT`/`FIELD_LON`; `clientWeather.ts` (NWS grid + Open-Meteo aloft) uses `FIELD_LAT`/`FIELD_LON`; `RawReportsSection` always shows `KAUS` TAF. | `src/components/TopMetricsGrid.tsx`, `src/lib/aviation.ts`, `src/lib/solar.ts`, `src/lib/advisories.ts`, `src/lib/clientWeather.ts`, `src/components/RawReportsSection.tsx` |

### Key Technical Gotchas
1. **Compact CONUS METARs lack tile fields.** Selecting a station outside the 150 NM local radius (e.g. `KDFW`, `KDEN`, `KJFK`) using only `metars-conus.json` would leave Temp, Dewpoint, Altimeter, Density Alt, Visibility, Weather, and Clouds blank. We need an on-demand full-METAR fetch (see Section 4).
2. **`50R` / `84R` / non-AWOS strips aren't in AWC data.** Neither `metars.cache.csv` nor `stations.cache.json` contains `50R` or `84R`. Combining the live METAR station list with a compact static airport index handles both reporting and non-reporting airports cleanly.
3. **Header search visibility.** Placing the search box inside `#controls` would hide it behind `header:hover` (`opacity: 0`). It should be its own always-visible header group.
4. **Misleading `50R` runway diagram.** Showing `RWY 18 / 36` wind components when another airport is selected would be inaccurate and potentially confusing.

---

## 3. Data Model & Shared Types

Add an `ActiveAirport` type (e.g. in `src/types/airport.ts` or `src/config/station.ts`):

```ts
export interface AirportRunwayEnd {
  rwy: number;
  headingTrue: number;
  preferredCalm?: boolean;
}

export interface AirportEntry {
  id: string;                          // Display identifier, e.g. '50R', 'KHYI', 'KDFW'
  icaoId?: string;                     // 4-letter ICAO if known
  faaId?: string;                      // 3-char FAA LID if known (e.g. 'HYI', 'AUS', 'T20')
  name: string;                        // Human-readable name, e.g. 'Lockhart Municipal' or 'San Marcos Muni, TX'
  lat: number;
  lon: number;
  elevFt?: number;                     // Elevation in ft MSL (optional)
  hasMetar?: boolean;                  // Hint for search ranking / badge
  priority?: number;                   // AWC priority (0 = major hub, 9 = small strip)
  metarPriority?: readonly string[];   // Optional preferred fallback METAR stations (e.g. 50R)
  runways?: readonly AirportRunwayEnd[]; // Optional runway ends (currently populated on HOME_AIRPORT only)
  timeZone?: string;                   // Optional IANA timezone for solar times
  supportsTraffic?: boolean;           // True only for airports backed by the ADS-B feed (currently HOME_AIRPORT)
}

export const HOME_AIRPORT: AirportEntry = {
  id: FIELD_ID,
  faaId: FIELD_ID,
  name: 'Lockhart Municipal',
  lat: FIELD_LAT,
  lon: FIELD_LON,
  elevFt: FIELD_ELEV_FT,
  hasMetar: false,
  priority: 0,
  metarPriority: PRIMARY_METAR_PRIORITY,
  runways: RUNWAY_ENDS,
  timeZone: LOCAL_TIMEZONE,
  supportsTraffic: true,
};
```

Helpers in a new `src/lib/airportSearch.ts`:
- `isHomeAirport(airport: AirportEntry): boolean` (`airport.id === HOME_AIRPORT.id` — used only for the Reset button highlight and the temporary `84R` exception).
- `buildAirportIndex(localMetars, conusMetars, extraAirports?): AirportEntry[]` — deduplicates by uppercased ID, always includes `HOME_AIRPORT` (`50R`), prefers richer metadata when merging (preserving `HOME_AIRPORT` fields like `runways`, `metarPriority`, `timeZone`, `supportsTraffic`).
- `searchAirports(index, query, limit = 12): AirportEntry[]` — case-insensitive, ranked matching:
  1. Exact `id` / `icaoId` / `faaId` match (also matches `'AUS'` → `'KAUS'`, `'T20'` → `'KT20'`)
  2. Prefix match on `id` / `icaoId` / `faaId`
  3. Word-prefix match in `name` (e.g. `"austin"`, `"marcos"`)
  4. Substring match in `name` / `id`
  5. Tie-break by `priority` (lower = major airport first), then `hasMetar`, then distance from `activeAirport` / alphabetical.
- `resolveActiveMetar(airport, reports, nowSec, maxRadiusNm = 100)` — single unified resolver used for **both `50R` and searched airports**:
  1. If `airport.metarPriority?.length`, check those IDs in order for a fresh obs (`nowSec - obsTime` in `[-300, 5400]`).
  2. Otherwise check for a fresh exact match on `airport.icaoId || airport.id` (or `K${airport.faaId}`).
  3. If none, pick the closest fresh observation with valid `lat`/`lon` using `distanceNm(airport.lat, airport.lon, obs.lat, obs.lon)`, returning `{ metar, distanceNm, isBorrowed: true }` (or `null` if nothing within `maxRadiusNm`).

---

## 4. Data Sources & On-Demand Full METAR Fetch

### Airport Search Index (`airports-index.json` on R2)
- **Generator script (`scripts/build-airports-index.mjs`):**
  - Downloads OurAirports public-domain `airports.csv` (`https://davidmegginson.github.io/ourairports-data/airports.csv`).
  - Filters to active US airports (`iso_country === 'US'`, types: `large_airport`, `medium_airport`, `small_airport`, `seaplane_base`; excludes `closed`, `heliport`, `balloonport`).
  - Extracts compact fields per airport: `id` (ICAO if present, else `gps_code`/`local_code`/`ident`), `icaoId`, `faaId`, `name` (with city/state, e.g. `"Lockhart Muni, TX"`), `lat`, `lon` (rounded to 4 decimals), `elevFt`, and an airport size/priority hint.
  - Writes `airports-index.json` (plus optional version/generatedAt metadata) ready to upload to R2.
- **Hosting & delivery:**
  - Upload to the `lfc-tv-weather` R2 bucket as `airports-index.json` (served at `https://data.weather.lockhartflyingclub.org/airports-index.json` with long `Cache-Control`, e.g. `public, max-age=86400`, since airport metadata rarely changes).
  - Add `VITE_AIRPORTS_INDEX_URL` in `.github/workflows/deploy-pages.yml` (mirroring `VITE_WEATHER_URL` / `VITE_METAR_CONUS_URL`).
  - Add a Worker `/api/airports-index` handler reading from `env.WEATHER_BUCKET` for local `pnpm dev:worker` (seeded locally via `wrangler r2 object put lfc-tv-weather/airports-index.json --local --file ...`) and a Nitro `/api/airports-index` route reading from the generated local JSON for `pnpm dev`.
  - Load lazily on the client (on first search focus or idle after initial render), and merge with `HOME_AIRPORT`, `RADAR_AIRPORTS`, `serverCache.metar`, and `serverCache.metarConus` so every live METAR station still gets its flight-category dot, priority rank, and fallback metadata even if the index hasn't finished loading yet.
- **Optional Enhancement:** Also include `elev` (converted `m → ft`) and `faaId` in `StationMeta` in `worker/src/metar.ts` and `src/server/weatherCache.ts` for non-US border stations in `metars-conus.json`.

### Full METAR Observations for Distant Airports
When the user selects an airport whose METAR (or nearest METAR) is **not** in the full 150 NM `weather.json` snapshot:
1. Immediately show whatever compact data exists in `metars-conus.json` (wind, flight category, raw METAR text) so the UI feels instant.
2. Fetch the full observation (plus 3-hour history for trend if desired) from an endpoint:
   - **Recommended:** Add a lightweight `/api/metar?ids=<ICAO>` proxy route (mirroring the existing `/api/tfr` pattern):
     - Cloudflare Worker: `worker/src/index.ts` calling `https://aviationweather.gov/api/data/metar?ids=<ICAO>&format=json&hours=3`, validating the ICAO regex (`/^[A-Z0-9]{4}$/`), edge-cached for `60s`.
     - Local Nitro server: `src/routes/api/metar.ts` with the same behavior and caching.
   - *(Note: Verify whether `aviationweather.gov/api/data/metar` sends CORS headers before considering a direct browser fetch; proxying via `/api/metar` avoids CORS issues and keeps User-Agent/validation consistent.)*
3. Merge the fetched full observation into a separate `selectedMetar` state (do not pollute the `50R` `serverCache.metar` entry), refreshing it every 5 minutes while that airport stays selected and clearing it on reset to `50R`.
4. Also consider pulling `TAF` for the selected/nearest station in the same optional lookup (or via `ids=` query) — otherwise hide/relabel the `KAUS` TAF when viewing another airport so it isn't mistaken for local.

---

## 5. UI & Component Changes

### 5.1 Header & Search UI (`src/components/HeaderBar.tsx`, new `src/components/AirportSearch.tsx`, `src/styles/app.css`)
- **Props for `HeaderBar`:**
  - `activeAirport: AirportEntry`
  - `airports: AirportEntry[]`
  - `onSelectAirport: (airport: AirportEntry) => void`
  - `onResetAirport: () => void`
  - Existing: `clockNowMs`, `onRefreshSweep`, `onSleepScreen`
- **Brand title (`HeaderBrand`):**
  - Always renders directly from `activeAirport`: `{activeAirport.id} · {activeAirport.name.toUpperCase()}` (with `overflow: hidden; text-overflow: ellipsis` so long names never push the clock off-screen), and `· {activeAirport.elevFt.toLocaleString()}' MSL` whenever `elevFt` is defined. No home-vs-alternate formatting branch needed (`HOME_AIRPORT` naturally renders `50R · LOCKHART MUNICIPAL · 532' MSL`).
- **Search control (`AirportSearch.tsx`):**
  - Always-visible compact group between `HeaderBrand` and `#controls` (with responsive layout rules for small viewports).
  - Text input (`type="search"`, placeholder `Search ICAO / airport…`, `aria-label="Search airport by ICAO or name"`).
  - **Reset / Return button** directly next to the input:
    - Label/title: `50R` / `Return to 50R` (e.g., home/reset icon + `50R`), clearly highlighted when `!isHomeAirport(activeAirport)` and disabled or subtle when already at `50R`.
    - Clicking clears the search query, closes the dropdown, and calls `onResetAirport()`.
  - Accessible combobox dropdown (`role="combobox"`, `role="listbox"`, `role="option"`):
    - Shows up to 12 matches with ICAO/FAA code, airport name, and flight category dot (if a METAR exists).
    - Full keyboard navigation: `ArrowDown` / `ArrowUp`, `Enter` to select, `Escape` to close/blur.
    - Selecting an item sets the active airport, clears/closes the dropdown, and blurs the input (nice for touchscreen/TV displays).
  - Ensure clicking inside the dropdown/input doesn't get swallowed by parent handlers, and add `onPointerDown` outside-click handling to close the dropdown.
  - Ensure the header remains clean in clubhouse TV / kiosk mode (`#controls` stays hover-revealed as before, while `AirportSearch` stays visible).

### 5.2 State Orchestration (`src/routes/index.tsx`)
- Hold `activeAirport: AirportEntry` state initialized to `HOME_AIRPORT` (no nullable `selectedAirport` split).
- Memoize `airportIndex` from `HOME_AIRPORT`, `RADAR_AIRPORTS`, lazily loaded `airports-index.json`, `serverCache.metar`, and `serverCache.metarConus`.
- Manage `remoteMetarCache` (populated via `/api/metar?id=...` whenever the resolved METAR station for `activeAirport` is not already present with full fields in `serverCache.metar`).
- Compute `{ metar, reports, distanceNm, isBorrowed }` uniformly via `resolveActiveMetar(activeAirport, mergedReports, nowSec)`.
- Pass `activeAirport` directly down to:
  - `HeaderBar`
  - `StatusBanner` (shows `{metar.icaoId} · {cat}` and borrowed distance when `isBorrowed`, or `no fresh METAR within 100 NM` when none exists)
  - `TopMetricsGrid`
  - `AdvisoriesSection`
  - `RawReportsSection`
  - `RadarPanel` (with `onIdleReset={handleResetToHome}`)
- Define `handleResetToHome()` (sets `activeAirport` back to `HOME_AIRPORT`, clears `remoteMetarCache`, resets search input query).
- When `mock` query param is active, leave `?mock=` untouched and note in tests.

### 5.3 Top Metrics & Auxiliary Sections
- **`TopMetricsGrid.tsx`:**
  - Accept `activeAirport: AirportEntry`.
  - Pass `activeAirport.elevFt` to `densityAltitude(metar, elevFt)` (update `src/lib/aviation.ts` to take optional `elevFt?: number | null`, defaulting to `FIELD_ELEV_FT` only for backward-compatible direct callers; `TopMetricsGrid` always passes `activeAirport.elevFt ?? null` so unknown elevation renders `—`).
  - **Runway cards (temporary home exception driven by data, not `if (50R)`):** Update `computeRunwayCards(metar, activeAirport.runways)`. When `activeAirport.runways?.length` is defined (currently `HOME_AIRPORT`), render the runway 18/36 diagram and cards; otherwise render a plain wind compass with direction arrow/calm ring and a subtle note (`Runway wind components unavailable`).
  - **Daylight (`src/lib/solar.ts`):** Parameterize `getSolarTimes(nowMs, dayOffset, lat, lon, timeZone)` and `getSolarCountdown(...)` and pass `activeAirport.lat`, `activeAirport.lon`, `activeAirport.timeZone ?? LOCAL_TIMEZONE`.
- **`AdvisoriesSection.tsx` / `src/lib/advisories.ts`:**
  - Parameterize `getAdvisories(data, nowMs, { lat: activeAirport.lat, lon: activeAirport.lon })` so the `50 NM` advisories list always filters around `activeAirport` using the CONUS SIGMET/AIRMET/TFR GeoJSON.
- **`RawReportsSection.tsx`:**
  - METAR well automatically shows the selected/nearest station's `rawOb`.
  - TAF well: when `!isHomeAirport(activeAirport)`, either display the fetched TAF for that station or show `KAUS TAF (home field)` / hide until Phase 2 so it isn't misread.
- **`ForecastSection.tsx` / `WindsAloftSection.tsx` (Phase 2 — explicit follow-up):**
  - Currently backed by `useClientWeather` hardcoded to `FIELD_LAT`/`FIELD_LON`.
  - Phase 1: label them clearly with `(50R)` when `!isHomeAirport(activeAirport)` (or keep clearly scoped), so pilots aren't misled.
  - Phase 2: parameterize `CLIENT_FEEDS` / `useClientWeather` by `{ lat, lon }` with abort/cancellation and keep `50R` cached for instant reset.

### 5.4 Radar Map, Range Rings, Hiding `84R`, and Inactivity Reset
- **`src/lib/radarMath.ts`:**
  - Update `buildProjectedStations()` (and callers `projectViewport()`, `findHoveredStation()`, `findHoveredTarget()`) to accept optional `options?: { homeAirport?: AirportEntry; hideStationIds?: ReadonlySet<string> }`:
    - When `!isHomeAirport(activeAirport)`: pass `hideStationIds: new Set(['84R'])` so **`84R` is completely hidden** (dot, label, wind barb, and hover hit target).
    - Also ensure `activeAirport` is always injected into `stations` (using its `metarId` if present, amber `#ffdc83` dot if no METAR) so it is visible on the map even if it's a non-METAR airport or outside `RADAR_AIRPORTS`.
    - Do **not** drop `activeAirport` in `declutterStations()`.
    - Generalize the `s.id === '50R'` forced-label fallback in `layoutStationLabels()` (line 1110) to `s.id === activeAirportId`.
    - Note `distanceNm(FIELD_LAT, FIELD_LON, ...)` on line 481 (used only when `!hasConus`) — pass `activeAirport.lat/lon` there too.
    - Note `projectAircraft()` line 780 (`cosFieldLat` / `distSqFromField`) — fine to pass `activeAirport` for sort order, though ADS-B feed remains centered on `50R` (out of scope to relocate upstream feed).
- **`src/lib/radarRenderer.ts`:**
  - Add `activeAirport?: AirportEntry` and `hideStationIds?: ReadonlySet<string>` to `DrawRadarSceneParams`.
  - Anchor the **25 / 50 / 100 NM range rings** (lines 363–382) to the selected airport's projected coordinates (computed directly from `activeAirport.lat`, `activeAirport.lon`, `world`, `left`, `top`) instead of `stations.find((s) => s.id === RADAR_AIRPORTS[0].id)`. Use `activeAirport.lat` for the cosine scale factor so ring sizes are geographically accurate at any latitude!
  - Skip drawing wind barbs for `activeAirport` if it has no on-field METAR (and skip `NO_METAR_AIRPORT_NAMES` entries that remain, like `50R`).
- **`src/components/RadarPanel.tsx`:**
  - Accept `activeAirport: AirportEntry` and `onIdleReset: () => void` props (keep ref `activeAirportRef.current` for animation/idle callbacks).
  - Replace hardcoded `FIELD_LAT`/`FIELD_LON` in `resetHome()`, `syncViewportSize()`, layer-switch auto-zoom, and idle reset with `activeAirportRef.current.lat` / `.lon`.
  - Add a `useEffect` triggered on `activeAirport.id` change:
    - Set `autoZoomRef.current = true`, clear hovered/pinned tooltip (`clearHoveredHit()`), reset `lastActivityRef.current = Date.now()`.
    - Compute `targetZoom = computeDefaultRadarZoom(width, height, activeAirport.lat, getDefaultRingRadiusNm(activeLayerRef.current))`.
    - If distance between current camera and `activeAirport` is large (e.g., > 500 NM) or returning via idle reset, jump straight (so tile loading isn't stalled flying across the country); otherwise smooth `panTo`.
    - Call `syncTiles(false)` and `scheduleDraw()`.
  - Update the **AWC iframe URL** helper to center on `activeAirport.lat` / `activeAirport.lon` when `awcMode` is toggled on.
  - **ADS-B Traffic gating (driven by `activeAirport.supportsTraffic`):**
    - Only `HOME_AIRPORT` sets `supportsTraffic: true` for now.
    - When `!activeAirport.supportsTraffic`:
      - Disable/pause `useTraffic({ enabled: trafficSupported, ... })` so no `/api/traffic` requests run.
      - Pass `trafficEnabled = false` to `drawRadarScene()` and `findHoveredTarget()`.
      - Force `activeLayer` to `'radar'`, stop the Radar↔Traffic auto-cycle timer, and hide/disable the `Traffic` toggle button (and the `≤ 12k'` / `All Alt` filter pill).
      - Returning to `HOME_AIRPORT` restores traffic polling and auto-cycle seamlessly.
  - **Inactivity reset** (lines 982–1015):
    - When `now - lastActivityRef.current >= IDLE_RESET_TIMEOUT_MS`: reset all existing radar states **and** call `onIdleReset()` so `activeAirport` returns to `HOME_AIRPORT` (`50R`), search input clears, header restores to `50R · LOCKHART MUNICIPAL · 532' MSL`, traffic resumes, and camera resets to `50R`.
    - Note: typing in the search input already fires `keydown` on `document`, resetting `lastActivityRef.current`. Also treat `focus`/`input` inside the search box as activity if needed.
    - Keep the radar toolbar `Reset` button re-centering on `activeAirport` (while the header button next to the search box explicitly returns to `50R`).

---

## 6. Phased Implementation Plan

> **Execution rule:** Each phase is a **self-contained, verifiable improvement** with its own tests and checks. **Stop after each phase**, provide a concise **summary of changes** and **what to verify** (exact checks, commands, and expected outcomes), and wait for human verification and git actions (commit/push/deploy) before starting the next phase.

### Phase 1: Unified `activeAirport` Model & Parameterized Pure Helpers
- **Deliverable:** All core data types, search/METAR resolution logic, and library helpers support any `AirportEntry` identically to `HOME_AIRPORT` (`50R`), with zero behavior change to the live UI yet.
- **Changes:**
  - `src/config/station.ts`: Add `AirportRunwayEnd`, `AirportEntry`, and `HOME_AIRPORT` (keeping existing `FIELD_*` exports intact).
  - `src/lib/airportSearch.ts`: Add `isHomeAirport`, `buildAirportIndex`, `searchAirports`, and `resolveActiveMetar` (supports `metarPriority`, exact ICAO/FAA match, and nearest-station fallback).
  - `src/lib/aviation.ts`: Add optional `elevFt` param to `densityAltitude()` and optional `runways` param to `computeRunwayCards()`.
  - `src/lib/advisories.ts`: Add optional `center` param to `getAdvisories()`.
  - `src/lib/solar.ts`: Add optional `lat`, `lon`, `timeZone` params to `getSolarTimes()` and `getSolarCountdown()`.
  - `src/lib/radarMath.ts`: Add optional `activeAirport` and `hideStationIds` support to `buildProjectedStations()`, `declutterStations()`, `layoutStationLabels()` (generalize `'50R'` fallback), `projectViewport()`, `findHoveredStation()`, and `findHoveredTarget()`.
  - `src/lib/radarRenderer.ts`: Anchor 25 / 50 / 100 NM range rings to `activeAirport.lat` / `.lon` and pass `hideStationIds` through.
- **Tests & Verification:**
  - Add `tests/airport-search.test.ts` covering:
    - Exact ICAO/FAA matching, prefix matching, name matching, ranking, and deduplication.
    - `resolveActiveMetar()` for `HOME_AIRPORT` (`metarPriority` fallback), exact hit, borrowed nearest fallback, max radius cutoff, and stale obs rejection.
    - `computeRunwayCards()` with `runways` provided vs. omitted.
    - `densityAltitude(metar, elevFt)`, `getAdvisories(..., center)`, and `getSolarTimes(..., lat, lon, timeZone)`.
    - `buildProjectedStations()` / `findHoveredTarget()` hiding `84R` when `activeAirport` is not `HOME_AIRPORT`, keeping `84R` visible at `HOME_AIRPORT`, and preserving `activeAirport` through decluttering.
  - Run `pnpm typecheck && pnpm test`.
- **Gate:** **Pause for human verification & git commit.**

---

### Phase 2: Static US Airport Index Generator & `/api/airports-index` Hosting
- **Deliverable:** A reproducible generator produces `airports-index.json` from OurAirports, served from R2 in prod and via `/api/airports-index` in local Worker & Nitro dev.
- **Changes:**
  - `scripts/build-airports-index.mjs`: Download OurAirports `airports.csv`, filter active US airports (`large_airport`, `medium_airport`, `small_airport`, `seaplane_base`), and emit compact `airports-index.json` (plus a small pure parser helper so it can be unit-tested cleanly).
  - `worker/src/index.ts`: Add `/api/airports-index` handler reading `airports-index.json` from `env.WEATHER_BUCKET` with `Cache-Control: public, max-age=86400` and CORS headers.
  - `src/routes/api/airports-index.ts`: Add Nitro route serving the local generated `airports-index.json` (graceful 404/JSON error if not yet generated).
  - `.github/workflows/deploy-pages.yml`: Add `VITE_AIRPORTS_INDEX_URL: https://data.weather.lockhartflyingclub.org/airports-index.json`.
- **Tests & Verification:**
  - Add unit tests in `tests/airport-index-builder.test.ts` covering CSV parsing (quoted commas, escaping), airport type/country filtering, ID selection (`icao`/`local_code`/`gps_code`), elevation conversion, and coordinate rounding.
  - Run `node scripts/build-airports-index.mjs`, inspect output count/size, and spot-check `50R`, `84R`, `KHYI`, `KAUS`, `KDFW`.
  - Seed local R2 (`pnpm airports:upload:local`) and smoke-test both `:8780/api/airports-index` and `:8787/api/airports-index`.
  - Run `pnpm typecheck && pnpm worker:typecheck && pnpm test && pnpm build:static`.
- **Gate:** **Pause for human verification, prod R2 upload (`pnpm airports:upload`), & git commit.**

---

### Phase 3: On-Demand Full METAR Endpoint (`/api/metar`)
- **Deliverable:** Any ICAO station outside the 150 NM local snapshot can be fetched on demand with full observation fields and 3-hour history for pressure trend.
- **Changes:**
  - Extract a small shared AWC JSON → `MetarObs` normalization & ICAO validation helper (usable by both Worker and Nitro, matching the existing `/api/tfr` pattern).
  - `worker/src/index.ts`: Add `/api/metar?id=<ICAO>` route calling `https://aviationweather.gov/api/data/metar?ids=<ICAO>&format=json&hours=3`, validating `/^[A-Z0-9]{4}$/`, returning `400` on invalid input, edge-cached `60s`, with CORS headers.
  - `src/routes/api/metar.ts`: Add matching Nitro route for local `pnpm dev`.
- **Tests & Verification:**
  - Add unit tests for ICAO validation, AWC JSON → `MetarObs` mapping (clouds, `VRB`, `altim` hPa/inHg, `visib`, `wxString`, `obsTime`), and empty/204 handling.
  - Smoke-test `GET /api/metar?id=KDFW` (200 with full fields) and `GET /api/metar?id=BAD!` (400) against both `:8780` and `:8787`.
  - Run `pnpm typecheck && pnpm worker:typecheck && pnpm test && pnpm build`.
- **Gate:** **Pause for human verification & git commit** (and confirm Worker deployment if pushing to `main`).

---

### Phase 4: Airport Search UI, Unified `activeAirport` Wiring, Traffic Gating & Idle Reset
- **Deliverable:** Full end-to-end feature live in the dashboard — search, header updates, METAR / nearest fallback, centered map & rings, `84R` hidden, ADS-B traffic disabled outside `50R`, manual return button, and 5-minute inactivity reset.
- **Changes:**
  - `src/components/AirportSearch.tsx`: Accessible combobox (`role="combobox"`, `listbox`, `option`, `↑`/`↓`/`Enter`/`Esc`, outside click to close) + adjacent Return to `50R` button.
  - `src/components/HeaderBar.tsx` & `src/styles/app.css`: Render `{activeAirport.id} · {activeAirport.name}` (plus `elevFt` when known) with ellipsis truncation; place `AirportSearch` as an always-visible header group outside `#controls`.
  - `src/routes/index.tsx`: Hold `activeAirport` state initialized to `HOME_AIRPORT`, lazily fetch `airports-index.json`, fetch/refresh `/api/metar` into `remoteMetarCache` when full obs isn't in `serverCache.metar`, resolve METAR uniformly via `resolveActiveMetar()`, and expose `handleResetToHome()`.
  - `src/components/RadarPanel.tsx`: Center/zoom on `activeAirport` (jump if > 500 NM, else smooth `panTo`), hide `84R` via `hideStationIds` when `!isHomeAirport(activeAirport)`, gate ADS-B traffic polling/rendering/auto-cycle/UI by `activeAirport.supportsTraffic`, center AWC iframe on `activeAirport`, keep toolbar `Reset` re-centering on `activeAirport`, and call `onIdleReset()` after `IDLE_RESET_TIMEOUT_MS`.
  - `src/components/StatusBanner.tsx`, `src/components/TopMetricsGrid.tsx`, `src/components/AdvisoriesSection.tsx`, `src/components/RawReportsSection.tsx`, `src/components/ForecastSection.tsx`, `src/components/WindsAloftSection.tsx`: Read from `activeAirport`, show borrowed-METAR distance, hide `50R` runway diagram when `activeAirport.runways` is empty, and label Phase 2 sections (`50R` / `KAUS`) clearly when `!isHomeAirport(activeAirport)`.
- **Tests & Verification:**
  - Add targeted unit/logic tests covering traffic-gating helpers, remote METAR merge/fallback precedence, and header/status formatting helpers.
  - Complete the Manual Verification Checklist (Section 7) in both `pnpm dev` and `pnpm dev:worker`.
  - Run `pnpm typecheck && pnpm worker:typecheck && pnpm test && pnpm build && pnpm build:static`.
- **Gate:** **Pause for human verification & git commit.**

---

### Phase 5: Dynamic NWS Forecast for `activeAirport`
- **Deliverable:** Switching `activeAirport` dynamically fetches and displays the **Next 6 hours · NWS forecast** for `activeAirport.lat` / `.lon` (keeping `50R` cached for instant return and leaving radar metadata polling untouched).
- **Changes:**
  - `src/lib/clientWeather.ts`: Parameterize the `grid` feed URL builder (`buildGridPointsUrl(lat, lon)`) and `fetchClientFeed('grid', signal, fetchImpl, coords)`.
  - `src/hooks/useClientWeather.ts`: Split/key the `grid` cache by rounded coordinates (`lat.toFixed(3),lon.toFixed(3)`) with `AbortController` cancellation on airport switch, retaining `HOME_AIRPORT`'s cached grid for instant reset. Keep `radar` polling independent so switching airports does not re-fetch radar metadata.
  - `src/routes/index.tsx` & `src/components/ForecastSection.tsx`: Pass the active airport's grid cache and remove the `(50R)` label once dynamic. Show a clean loading/error state while fetching (and handle non-US / out-of-NWS-coverage coordinates gracefully with `Forecast unavailable`).
- **Tests & Verification:**
  - Add unit tests in `tests/client-weather.test.ts` covering coordinate-parameterized grid URLs, cancellation on airport change, cache hit when returning to `50R`, and graceful handling of NWS 404/non-CONUS responses.
  - Verify switching `50R` → `KDFW` → `KLAX` → `50R` updates the 6-hour table (and local timezone/zone abbreviation if available) and restores `50R` instantly without extra requests.
  - Run `pnpm typecheck && pnpm test && pnpm build && pnpm build:static`.
- **Gate:** **Pause for human verification & git commit.**

---

### Phase 6: Dynamic Winds Aloft for `activeAirport`
- **Deliverable:** Switching `activeAirport` dynamically fetches and displays **Winds aloft · GFS / MSL** from Open-Meteo for `activeAirport.lat` / `.lon` (with coordinate-keyed caching and instant reset to `50R`).
- **Changes:**
  - `src/lib/clientWeather.ts`: Parameterize the `aloft` feed URL builder (`buildAloftUrl(lat, lon)`) and `fetchClientFeed('aloft', signal, fetchImpl, coords)`.
  - `src/hooks/useClientWeather.ts`: Reuse the same coordinate-keyed caching and `AbortController` pattern from Phase 5 for `aloft` (retaining `HOME_AIRPORT`'s cached aloft data).
  - `src/routes/index.tsx` & `src/components/WindsAloftSection.tsx`: Pass the active airport's aloft cache and remove the `(50R)` label.
- **Tests & Verification:**
  - Extend `tests/client-weather.test.ts` covering coordinate-parameterized aloft URLs, cancellation on rapid switching, and cache retention for `HOME_AIRPORT`.
  - Verify switching `50R` → `KDEN` → `KJFK` → `50R` updates winds aloft speeds/directions/temps (note high-elevation sites like `KDEN` showing `Unavailable` below surface pressure levels as expected).
  - Run `pnpm typecheck && pnpm test && pnpm build && pnpm build:static`.
- **Gate:** **Pause for human verification & git commit.**

---

### Phase 7: Dynamic TAF for `activeAirport`
- **Deliverable:** Switching `activeAirport` displays the **TAF** for the selected airport (or the resolved/nearest TAF station when the selected airport doesn't publish one), instead of always showing `KAUS`.
- **Changes:**
  - `worker/src/index.ts`: Add `GET`/`HEAD` `/api/taf?id=<ICAO>` route proxying `https://aviationweather.gov/api/data/taf?ids=<ICAO>` (validating `/^[A-Z0-9]{4}$/`, returning `400` on invalid IDs, `200 { icaoId, fetched, text }` with `caches.default` edge caching for `300s`, CORS headers, graceful empty text on `204`).
  - `src/routes/api/taf.ts`: Add matching Nitro route for local `pnpm dev`.
  - `src/routes/index.tsx`: Manage `remoteTafCache` keyed by target ICAO (`HOME_AIRPORT` continues reading `serverCache.taf` for `KAUS` with zero extra requests). When viewing another airport, request `/api/taf?id=<targetIcao>` (trying `activeAirport.icaoId`, then `resolvedMetar.metar.icaoId` if different and no TAF is returned).
  - `src/components/RawReportsSection.tsx`: Remove the hardcoded `KAUS TAF (home field)` label when displaying a dynamic TAF, and clearly show the station code (or `<ID> TAF unavailable` if none exists).
- **Tests & Verification:**
  - Add unit tests for ICAO validation, response parsing, empty/`204` handling, and fallback selection.
  - Smoke-test `GET /api/taf?id=KDFW` (200 with TAF), `GET /api/taf?id=T82` or invalid ID (400), and verify switching `50R` → `KDFW` → `50R` updates and restores `KAUS` TAF.
  - Run `pnpm typecheck && pnpm worker:typecheck && pnpm test && pnpm build && pnpm build:static`.
- **Gate:** **Pause for human verification & git commit** (plus Worker deploy if pushing to `main`).

---

### Phase 8: Static Runway Data & Dynamic Runway Wind Cards
- **Deliverable:** Include compact runway headings from OurAirports `runways.csv` in `airports-index.json` so **runway wind cards and the wind-compass runway overlay** work across US airports, not just `50R`.
- **Changes:**
  - `scripts/build-airports-index.mjs` (+ `.d.mts`): Download OurAirports `runways.csv` (or `--runways <file>`), filter open runways (`closed !== '1'`) with valid true headings (`le_heading_degT` / `he_heading_degT`) and numeric ident pairs (skipping helipads `H1` etc.), attach compact runway pairs (e.g., ordered by length descending, capped to keep JSON size small) to each airport in `data/airports-index.json`. Preserve `HOME_AIRPORT`'s `preferredCalm: true` on RWY `18`.
  - `src/config/station.ts`: Optionally extend `AirportRunwayEnd` with `lengthFt?` / `surface?` / `pairId?` while keeping `rwy` (string or number to handle `18L`/`18R` parallel runways!).
  - `src/lib/aviation.ts`: Update `computeRunwayCards()` to support alphanumeric runway designators (`17L`, `35R`, `18`, `36`) and pick the best wind pair when an airport has multiple runways.
  - `src/components/TopMetricsGrid.tsx`: Render the runway overlay and wind cards for the active/best-wind runway pair when `activeAirport.runways` has data (with clean handling for `18L`/`36R` labels, multiple pairs, and calm-wind fallback without a hardcoded `preferredCalm` note when none is defined).
- **Tests & Verification:**
  - Extend `tests/airport-index-builder.test.ts` covering `runways.csv` parsing, closed/helipad filtering, heading extraction, parallel runway labels (`17L`/`35R`), and sorting by length.
  - Extend `tests/aviation.test.ts` / `tests/airport-search.test.ts` for parallel runway designators and multi-runway selection.
  - Re-run `pnpm airports:upload:local`, inspect updated JSON raw/gzip size, and spot-check `50R`, `84R`, `KHYI`, `KAUS`, `KDFW`, and `T82` in the Wind tile.
  - Run `pnpm typecheck && pnpm worker:typecheck && pnpm test && pnpm build && pnpm build:static`.
- **Gate:** **Pause for human verification, prod R2 upload (`pnpm airports:upload`), & git commit.**

---

## 7. Manual Verification Checklist

- [ ] At load, display shows `50R · LOCKHART MUNICIPAL · 532' MSL`, `84R` is visible on radar, range rings center on `50R`, and Reset button is disabled/subtle.
- [ ] Searching `"KDFW"`, `"DFW"`, or `"Dallas"` returns matching airports in the dropdown with keyboard navigation (`↑`/`↓`/`Enter`/`Esc`).
- [ ] Selecting `KDFW` updates header to `KDFW · DALLAS/FT WORTH INTL, TX, US` (with elevation if present), shows `KDFW`'s full METAR (clouds, vis, wind, temp, dewp, altim, density alt), centers the map & 25/50/100 NM rings on `KDFW`, **hides `84R`**, and **hides/stops ADS-B Traffic** (no `/api/traffic` requests in DevTools).
- [ ] Selecting an airport without an active METAR shows the **nearest** station's METAR with a clear borrowed indicator and distance, while still centering the map and rings on the selected airport.
- [ ] Clicking the Reset / Return button next to the search box immediately restores `50R`, header title/elevation, `84R` on the radar, range rings, runway 18/36 cards, and clears the search input.
- [ ] Leaving the app idle past `IDLE_RESET_TIMEOUT_MS` automatically resets back to `50R` (header, METAR, radar center, rings, `84R` visible, search input cleared).
- [ ] Long airport names truncate cleanly without overflowing or clipping the clock/controls.
- [ ] Verify behavior in both local Nitro mode (`pnpm dev`) and local Worker mode (`pnpm dev:worker`).

---

## 8. Confirmed Decisions & Open Items

1. **Inactivity timeout duration (Confirmed):** Reuse the existing `IDLE_RESET_TIMEOUT_MS` (5 minutes).
2. **Non-METAR airport coverage (Confirmed — Option B):** Generate a static US airport index (`airports-index.json`) via `scripts/build-airports-index.mjs` from OurAirports `airports.csv`, upload it to the `lfc-tv-weather` R2 bucket, lazily load it on the client, and merge it with live METAR stations.
3. **Alternate-airport Forecast, Winds Aloft, and TAF (Confirmed — Phase 2):** Keep clearly marked as `50R` / `KAUS` in Phase 1; fetch NWS grid, Open-Meteo winds aloft, and station TAF dynamically in Phase 2.
4. **Toolbar `Reset` button vs Header Return button (Confirmed):** Toolbar `Reset` re-centers the radar on the *currently selected* airport; the header Return button next to the search box resets the whole dashboard back to `50R`.
5. **ADS-B Traffic (Confirmed — disabled for non-home airports):** Driven by `activeAirport.supportsTraffic` (true only on `HOME_AIRPORT` for now). When viewing any other airport, `/api/traffic` polling is stopped, auto-cycle stays on Radar, and the Traffic toggle/filter controls are hidden.
6. **URL query param (`?airport=KDFW`):** Recommend keeping selection in React state only so the clubhouse TV never reloads stuck on another airport.
