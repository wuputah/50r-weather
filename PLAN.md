# LFC TV — Current Design, Features & TanStack Start Reimplementation Plan

> **Purpose:** Reference specification of the existing LFC TV (`50R`) clubhouse weather & aviation dashboard and a concrete blueprint for reimplementing it in **TanStack Start** (React + TypeScript + Vite + Nitro/Node server).

---

## Part I — Current Design & Features Summary

### 1. Product Overview & Domain Identity

LFC TV is a single-screen, fixed-viewport (`100dvh`) aviation weather kiosk dashboard built for the **Lockhart Flying Club** at **Lockhart Municipal Airport (`50R`)**, Lockhart, Texas.

- **Airport constants:**
  - **Identifier / Name:** `50R · LOCKHART MUNICIPAL`
  - **Coordinates:** `29.8503°N, -97.6724°W`
  - **Field Elevation:** `532 ft MSL`
  - **Runway:** `18 / 36` (true headings `182°` and `002°`, depicted `2°` clockwise of North)
  - **Local Timezone:** `America/Chicago` (`CST` / `CDT`)
- **On-field observation limitation:** `50R` has no AWOS/ASOS. Current surface observations fall back across nearby reporting stations in priority order: `KHYI` (San Marcos) → `KAUS` (Austin-Bergstrom) → `KBAZ` (New Braunfels).
- **Safety posture:** Every primary metric reflects the reporting station in the status banner, displays observation age (`>45 min` amber, `>60 min` red) and feed check age, prefixes computed estimates (`Est. density alt`, `Est. cloud base`, `Est. freezing alt`), and anchors a persistent footer disclaimer:
  > *"Nearby observations and model forecasts are informational only. Obtain an official weather briefing before flight."*

---

### 2. Visual Design System & Layout (`index.html`, `css/styles.css`, `css/burnin.css`)

#### 2.1 Viewport & Typography
- Fixed full-screen kiosk shell (`height: 100dvh; overflow: hidden`), wrapped in `#stage` with `6px` body padding to allow pixel shifting without clipping.
- Responsive base font scaling: `clamp(10px, min(1.18vw, 1.95vh), 26px)` using `system-ui, sans-serif` and `font-variant-numeric: tabular-nums` on telemetry values and forecast tables.

#### 2.2 Color Tokens
- **Background:** `#081725` (page), `#10283d` (header with `1px solid #c4a46a` gold bottom border)
- **Surfaces:** `linear-gradient(155deg, #19384c, #102638)` with `1px solid #426074` border, `border-radius: 10px`, `box-shadow: 0 2px 5px #0002`
- **Inset cards:** `#0d2539` (wind runway cards, forecast first row, ceiling layer card with `#c4a46a` gold border), `#0d253988` (non-ceiling cloud layers)
- **Text:** Primary `#f4f7fa`, muted `#b6cadd`, section headers `#b8d3e9` (uppercase), ceiling highlight `#ffdc83`
- **Interactive controls:** `#315675` default; header/radar toolbar buttons `#24455e` with `1px solid #55748a` border
- **Semantic colors:**
  - **Flight category badges (`.flightbadge`):** `VFR` `#008000`, `MVFR` `#235ba5`, `IFR` `#a52c35`, `LIFR` `#8c327f`, `Unknown` `#44515d`
  - **Flight category text / radar dots:** `VFR` `#00c853`, `MVFR` `#2979ff`, `IFR` `#ff4545`, `LIFR` `#e040fb`, `Unknown` `#aab5bf`
  - **Wind speed & crosswind severity (`windColor`):** `≤10 kt` `#00c853`, `11–19 kt` `#ffd740`, `≥20 kt` `#ff4545`, missing `#aab5bf`
  - **Runway wind labels:** Headwind / `FAVORED` / `PREFERRED` `#00c853`, Tailwind `#ffd740`
  - **Forecast thresholds:** Precip `≥40%` `#83c8ff`, Thunder `≥20%` `#ffd18a`
  - **Advisories:** Clear `#76ce91`, active/incomplete `#f0c675`, `SIGMET` tag `#ff5555`

#### 2.3 Screen Regions
1. **Header (`<header>`):**
   - Left: `50R · LOCKHART MUNICIPAL • 532' MSL`
   - Right-aligned hidden controls (`#controls`, `opacity: 0` until `header:hover`, `#controls:hover`, or `:focus-visible`): `Screen Refresh` (`Shift+R`) and `Sleep Screen`.
   - Far right: Live 1-second clock (`Thu, Dec 11, 11:53 AM CST • 1753Z`).
2. **Status Ribbon (`.muted`):**
   - `<STATION> Weather` + flight-category pill + `• <age> min old` (colored amber `>45m`, red `>60m`) + `• Feed checked <N> min ago` (or `No fresh observation • Current METAR unavailable`).
3. **Top Metrics Grid (`.grid`, height `28vh`, 6 columns: `1fr 1fr 3.5fr 1fr 1fr 1fr`):**
   - **Col 1 — Clouds (`.cloudtile`):** Sorted list of reported layers (`FEW`/`SCT`/`BKN`/`OVC`/`OVX`/`VV`) with height AGL and `CB`/`TCU` suffix; first `BKN`/`OVC`/`OVX`/`VV` layer renders as a highlighted `Ceiling` card; falls back to `CLR`/`SKC`/`NSC`/`NCD`/`CAVOK` ("No ceiling") or `Observation unavailable`.
   - **Col 2 — Visibility + Weather (`.tilestack`, `.compact-top` when present weather exists):**
     - `Visibility` tile (`X SM`, or `—`).
     - Conditional `Weather` tile (hidden when `wxString` is empty or `NSW`): decoded plain-English present weather (e.g., `-RA BR` → `Light rain, mist`, `+TSRA BR` → `Thunderstorm with heavy rain, mist`, `+FC` → `Tornado / waterspout`) with raw METAR `wxString` subline.
   - **Col 3 — Wind & Runway Analysis (`.windtile`, `3.5fr` wide):**
     - Left: `120×120` SVG compass rose (`10°` minor / `30°` major ticks, `N/E/S/W`), Runway `18/36` rotated `2°` true, directional wind arrow colored by `max(wspd, wgst)` (cyan center circle when calm; no arrow when `VRB`), plus wind readout (`270° 22G34 kt`, `Calm`, `VRB X kt`).
     - Right: Cards for `RWY 18` (`182°`) and `RWY 36` (`002°`) showing headwind/tailwind, crosswind (`from left`/`from right`), gust head/cross breakdown, and `FAVORED` tag (`headwind ≥ 2 kt`). When calm or variable, marks `RWY 18` as `PREFERRED` and displays `"18 is preferred in calm winds. Check for traffic in the pattern."`
   - **Col 4 — Temp / Dewpoint (`.tilestack`):**
     - `Temp` (`°C`) + `°F` conversion + `Est. freezing alt` (`MSL` or `Surface`, hidden above `18,000 ft`).
     - `Dewpoint` (`°C`) + `Spread X°C` + `Est. cloud base` (`MSL` or `Surface`).
   - **Col 5 — Altimeter / Est. Density Alt (`.tilestack`):**
     - `Altimeter` (`inHg`, 2 decimals) + 3-hour barometric trend (`↑`/`↓`/`→`/`Steady (3h)`/`Trend unavailable`).
     - `Est. density alt` (`ft MSL` or `—`).
   - **Col 6 — Daylight (`.tile.daylight`):**
     - Client-calculated local times for `Civil dawn`, `Sunrise`, `Sunset`, `Civil dusk`.
4. **Lower Dashboard (`.dashboard`, `1.3fr` left / `1fr` right; becomes `1fr` fullscreen radar in `body.radarfull`):**
   - **Left Stack (`.leftstack`):**
     - **Next 6 hours • NWS forecast:** Transposed hourly table for the next 6 whole hours showing `Ceiling AGL`, `Visibility SM`, `Wind dir (true)`, `Wind speed (kt)` (gust shown when `gust - wind ≥ 5 kt`), `Precip %`, `Thunder %`, `Temp °C`, and `Category`.
     - **Aviation advisories · 50 NM:** Active `SIGMET`s and `G-AIRMET`s intersecting or within `50 NM` of `50R`, or `No matching advisories within 50 NM` / `Coverage incomplete — verify (...)`.
     - **Bottom Reports (`.bottomreports`, `1.1fr` / `2.55fr`):**
       - **Winds aloft • GFS / MSL:** Table for `3,000`, `6,000`, `8,000`, `9,000`, `10,000 ft MSL` showing `°T` (nearest `10°`), `kt`, `°C`.
       - **Raw aviation reports:** Raw METAR (`rawOb`) + `KAUS` TAF (with loading/error/unavailable fallbacks).
   - **Right Panel — Regional Radar (`.radarpanel`):**
     - Toolbar: `NOAA Aviation Weather` / `Local Radar` toggle, `Open NOAA` external link, Zoom `−` / `+`, `Home`, `Expand` / `Back` (auto-reverts after `60 s`), `Pause` / `Play`.
     - Local `<canvas>` mode: `13`-frame 60-minute animated NEXRAD loop over Esri Dark Gray Canvas (with dormant FAA Sectional path), `25/50 NM` range rings around `50R`, wind barbs, flight-category station dots/labels, drag-to-pan, zoom `6–12` (persisted in `localStorage['radarZoom']`), hover station tooltip with age & raw METAR, and 5-minute idle reset.
     - External `<iframe>` mode: embeds NOAA AWC Graphical Forecasts (`aviationweather.gov/gfa/...`).

---

### 3. Server & External Data Architecture (`server.py`)

`server.py` runs Python's `ThreadingHTTPServer` on `127.0.0.1:8780` with `Cache-Control: no-store` on all responses. Eight daemon threads poll external keyless APIs into a thread-safe in-memory `cache` dictionary (`{ [key]: { data?, fetched, error? } }`), retrying errors every `30 s` while retaining the last successful payload.

| Cache Key | Upstream URL & Params | Poll Interval | Frontend Freshness TTL | Notes |
| --- | --- | --- | --- | --- |
| `metar` | `https://aviationweather.gov/api/data/metar?ids=KHYI,KAUS,KBAZ,KEDC,KGTU,KSSF,KSAT,KT20,K3T5,KGYB&format=json&hours=4` | `300 s` | `10,800 s` (obs max `5,400 s` / `-300 s` future skew); `1,800 s` on radar | 4h window supports 3h pressure trend |
| `taf` | `https://aviationweather.gov/api/data/taf?ids=KAUS` (`Accept: text/plain`) | `600 s` | `43,200 s` | CRLF normalized to LF |
| `grid` | Two-step: `https://api.weather.gov/points/29.8503,-97.6724` → `properties.forecastGridData` (`Accept: application/geo+json`) | `900 s` | `3,600 s` | ISO-8601 interval series |
| `radar` | `https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json` | `300 s` | `1,800 s` (`meta.valid` age `≤ 1,800 s`; frames stale `> 5,400 s`) | Provides newest `meta.valid` timestamp |
| `aloft` | `https://api.open-meteo.com/v1/forecast?latitude=29.8503&longitude=-97.6724&models=gfs_seamless&wind_speed_unit=kn&forecast_hours=3&past_hours=1&hourly=...` | `1,800 s` | `3,600 s` | `wind_speed`, `wind_direction`, `geopotential_height`, `temperature` at `1000, 975, 950, 925, 900, 850, 800, 750, 700 hPa` |
| `sigmet` | `https://aviationweather.gov/api/data/airsigmet?format=geojson` | `300 s` | `900 s` | Handles `204` as empty `FeatureCollection`; validates GeoJSON |
| `airmet` | `https://aviationweather.gov/api/data/gairmet?format=geojson` | `300 s` | `900 s` | Handles `204` as empty `FeatureCollection`; validates GeoJSON |
| `forecast` | `https://api.open-meteo.com/v1/forecast?...&forecast_days=7` | `900 s` | *(unused)* | Fetched on server, currently unused by frontend |

- **HTTP Routes:**
  - `GET/HEAD /api/version` → `{"version": "2.0"}`
  - `GET/HEAD /api/weather` → entire `cache` JSON snapshot
  - Static routes: `/`, `/index.html`, `/admin.html`, `/css/*`, `/js/*`, `/media/*` (path traversal guarded).
- **Client Refresh:** Frontend fetches `/api/weather` every `30 s` (or reads `?mock=ifr|gusty|storm` via `js/mock.js`).

---

### 4. Aviation Calculations, Parsing & Radar Rendering Details

#### 4.1 Meteorological & Performance Formulas (`js/weather.js`)
- **Altimeter:** `altim_hPa * 0.02953` (`inHg`).
- **3-hour Pressure Trend:** Finds same-station METAR `9,000–12,960 s` (`2.5–3.6 h`) earlier closest to `10,800 s`:
  - `|Δ| < 0.005` → `Steady (3h)`
  - `Δ ≥ +0.02` → `↑`, `Δ ≤ -0.02` → `↓`, else `→` with signed 2-decimal `inHg`.
- **Density Altitude (humid virtual-temperature method):**
  - Valid bounds: `850 ≤ altim ≤ 1100 hPa`, `-80 ≤ temp ≤ 60 °C`.
  - `pressureAlt = 532 + 145442.16 * (1 - (altim / 1013.25)^0.190263)`
  - `stationPress = 1013.25 * (1 - pressureAlt / 145442.16)^5.25588`
  - `vaporPress = 6.1121 * 10^((7.5 * min(dewp, temp)) / (237.3 + min(dewp, temp)))` (when valid `dewp`, else `0`)
  - `virtualTempK = (temp + 273.15) / (1 - (vaporPress / stationPress) * 0.378)`
  - `densityAlt = round(145442.16 * (1 - ((stationPress / 1013.25) / (virtualTempK / 288.15))^0.234969))`
- **Est. Cloud Base (LCL):** `round((532 + (max(0, temp - dewp) / 2.5) * 1000) / 100) * 100` (or `532` if spread `= 0`).
- **Est. Freezing Altitude:** `round((532 + (temp / 2) * 1000) / 100) * 100` (or `532` if `temp ≤ 0`), shown up to `18,000 ft`.
- **Flight Category:** Uses `m.fltCat` if valid (`VFR|MVFR|IFR|LIFR`), else computes from visibility SM and lowest ceiling (`BKN|OVC|OVX|VV`): `<1 SM` or `<500 ft` → `LIFR`; `<3 SM` or `<1000 ft` → `IFR`; `≤5 SM` or `≤3000 ft` → `MVFR`; else `VFR`.
- **Clouds Parsing:** Reads `m.clouds` array, falling back to regex on `m.rawOb` (pre-`RMK`) for `(FEW|SCT|BKN|OVC|OVX|VV)(\d{3})(CB|TCU)?` and clear-sky tokens (`CLR|SKC|NSC|NCD|CAVOK`).
- **METAR Weather Decoder:** Parses `[VC|+|-][TS|SH][MI|PR|BC|DR|BL|FZ][DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS]+` plus `+FC` and `NSW`.
- **NWS Grid Expansion:** Parses ISO-8601 durations `P(nD)?T(nH)?(nM)?` into hourly slots for the next 6 whole hours; converts `ceilingHeight` m → ft (negative = `None`), `visibility` m → SM, `windSpeed`/`windGust` km/h → kt.
- **Winds Aloft Interpolation:** Picks GFS hour closest to now; converts pressure-level `(wind_direction, wind_speed)` to vector components `(u = s·sin θ, v = s·cos θ)` and height `z` to ft; linearly interpolates `u, v, temperature` across bracketing levels for `[3000, 6000, 8000, 9000, 10000] ft MSL`; converts back via `atan2(u, v)` rounded to `10°` (`0` → `360`).
- **Advisory Geofencing (50 NM):** Converts Polygon/MultiPolygon rings to local NM offsets (`Δlon·60·cos(lat)`, `Δlat·60`), tests point-in-polygon (ray casting) and minimum distance to ring segments `≤ 50 NM`. Ignores `FZL`/`FREEZ` `LineString`/`MultiLineString` G-AIRMETs. Filters SIGMETs by `[validTimeFrom, validTimeTo]` and G-AIRMETs by `|now - validTime| ≤ 5,400 s`.
- **Solar Twilight:** NOAA simplified equation for today in `America/Chicago` using zenith `91.033°` (sunrise/sunset) and `96°` (civil dawn/dusk).

#### 4.2 Radar Map & Wind Barbs (`js/radar.js`)
- **Canvas Geometry:** `384×284` logical map; renders at `scale = 2` (`768×568`) for zoom `6–11` and `scale = 1` (`384×284`) for zoom `12` (`z = zoom + (scale === 2 ? 1 : 0)`).
- **Direct Client Tile URLs:**
  - Base & Reference: `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/{World_Dark_Gray_Base|World_Dark_Gray_Reference}/MapServer/tile/{z}/{y}/{x}`
  - Radar overlay (`alpha = 0.5`): `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/ridge::USCOMP-N0Q-{YYYYmmddHHMM}/{z}/{x}/{y}.png` (`13` frames from `-60m` to `0m` in `5m` increments)
  - Dormant FAA Sectional URL (implemented in `layer`, currently unexposed in UI): `https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/VFR_Sectional/MapServer/tile/{z}/{y}/{x}`
- **Plotted Airports (11):** `50R`, `KHYI`, `KAUS`, `KBAZ`, `KEDC`, `KGTU`, `KSSF`, `KSAT`, `T20` (`KT20`), `3T5` (`K3T5`), `KGYB`.
- **Wind Barbs:** Custom 2-pass outlined vector barbs (white `#ffffff` sustained pennants/full/half barbs, red `#ff4545` gust deltas including split half/full barb logic, calm concentric ring, no barb for `50R` or `VRB`). Labels automatically position left/right to avoid overlapping barbs.
- **Loop & Interaction:** `700 ms` per frame; drag pan (clamped to CONUS `[20..50]°N, [-125..-65]°W`), zoom buttons, home reset, expand (`60 s` auto-collapse), and `5 min` total idle reset.

---

### 5. Burn-In Protection, Hardware Control & Mock Scenarios

- **Burn-In & LCD Image-Retention Protection (`js/burnin.js`, `css/burnin.css`):**
  - **Pixel shift:** Translates `#stage` every `2 min` along a 14-step `±6 px` loop (`2.5 s` transition).
  - **Color/luma sweep (`#burnin-sweep`):** `12 s` full-screen multi-stop diagonal gradient sweep every `30 min` (deferred `2 min` if active pointer/key interaction), manual trigger via button or `Shift+R`, dismissible on pointer/key.
  - **Quiet-hours / manual sleep (`#burnin-sleep`):** Black `#000` overlay active from `22:00` to `07:00` `America/Chicago` (checked every `15 s`) or via `Sleep Screen` button; touching/clicking/pressing a key wakes and snoozes auto-sleep for `15 min`.
- **Roku TV ECP Power Scheduler (`server.py`):**
  - Optional HTTP POSTs to `http://{ROKU_TV_IP}:8060/keypress/{PowerOff|PowerOn|InputHDMI{n}}` at `22:00` off and `07:00` on (`America/Chicago`), checked every `20 s` once per calendar day.
- **Mock Scenarios (`js/mock.js`):**
  - `?mock=ifr`, `?mock=gusty`, `?mock=storm` generate time-shifted synthetic `metar`, `taf`, `grid`, `aloft`, `sigmet`, `airmet`, and `radar` payloads for offline UI verification.

---

### 6. Known Legacy Artifacts & Repo Discrepancies to Resolve

1. **Launcher/README vs Server mismatch:** `Start LFC TV.command` and `README.md` reference port `8771` and `/api/version === '1.1'`, whereas `server.py` currently binds `127.0.0.1:8780` and returns `{'version': '2.0'}`.
2. **Orphaned Admin & Announcements stubs:** `admin.html`, `css/admin.css`, `js/admin.js`, `announcements.txt`, `media/`, and unused CSS rules (`#media`, `#notice`, `textarea`, `.wide`) remain from v1, but `server.py` has no `/api/announcements` endpoints and `index.html`/`app.js` no longer display announcements or media slides.
3. **Unused Server Poll (`forecast`):** `server.py` polls Open-Meteo `forecast` every `900 s`, but the frontend does not consume `data.forecast`.
4. **Dormant FAA Sectional Toggle (`toggleChart`):** `js/radar.js` implements FAA VFR Sectional tile loading and `localStorage['sectional14']` persistence, but no UI button in `app.js` invokes `toggleChart()`.
5. **Reference Build Guide (`doc/Clubhouse-TV-Build-Guide.md`):** Documents the broader DuckWorksTV Raspberry Pi video-channel + kiosk platform (SQLite, `yt-dlp`, `ffmpeg`, SSE); the current `LFC-TV` app is strictly the weather/pilot dashboard + Roku ECP subset.

---

## Part II — Reimplementation Plan in TanStack Start

### 1. Target Architecture & Stack

- **Framework:** **TanStack Start** (React 19 + TypeScript + Vite + TanStack Router + Nitro server runtime).
- **Deployment / Runtime Requirement:** Must deploy with a **long-lived Node/Bun server preset** (not stateless serverless/edge functions), because the server maintains:
  1. An in-memory upstream weather cache with background refresh timers (avoiding redundant external requests on every browser poll or kiosk reload).
  2. The optional `America/Chicago` wall-clock Roku TV ECP power scheduler.
- **Styling:** Port existing semantic CSS tokens (`css/styles.css`, `css/burnin.css`) as global stylesheet or Tailwind v4 theme variables + CSS modules. Keeping the exact `100dvh` flexbox/grid architecture and `clamp(...)` fluid typography ensures 1:1 visual parity on 720p, 1080p, and 4K TV displays.

---

### 2. Proposed File & Module Structure

```text
src/
├── config/
│   └── station.ts               # Typed config from env vars (defaults: 50R, 532ft, Rwy 18/36, stations, Roku)
├── types/
│   └── weather.ts               # Strongly typed METAR, NWS Grid, GFS Aloft, GeoJSON, Radar, CachePayload
├── lib/                         # Pure isomorphic domain logic (unit-testable, zero DOM dependencies)
│   ├── aviation.ts              # densityAltitude, condensationAltitude, freezingAltitude, flightCat,
│   │                            # trend, parseClouds, windComponents, interpolateAloft, expandNwsGrid
│   ├── wxDecode.ts              # decodeWeather, decodeWxToken
│   ├── advisories.ts            # 50 NM polygon/distance filtering & formatting for SIGMET / G-AIRMET
│   ├── solar.ts                 # NOAA civil dawn / sunrise / sunset / civil dusk equations
│   ├── windBarb.ts              # buildBarbFeathers & canvas drawing helpers
│   ├── time.ts                  # America/Chicago formatting, tzAbbr, local time, fresh()
│   └── mock.ts                  # Deterministic ifr / gusty / storm scenario generators
├── server/
│   ├── weatherCache.ts          # Singleton background poller (metar, taf, grid, radar, aloft, sigmet, airmet)
│   ├── rokuScheduler.ts         # Optional ECP keypress client & 22:00 / 07:00 scheduler
│   └── bootstrap.ts             # Nitro server plugin / once-per-process initializer
├── routes/
│   ├── __root.tsx               # HTML shell, metadata, global CSS, error boundary
│   ├── index.tsx                # Main dashboard route (loader fetches initial cache; ?mock= support)
│   └── api/
│       ├── version.ts           # GET /api/version (compat for healthchecks/launchers)
│       └── weather.ts           # GET /api/weather (JSON snapshot with Cache-Control: no-store)
└── components/
    ├── StageShell.tsx           # #stage wrapper + burn-in pixel shift, sweep, sleep overlays, header & footer
    ├── HeaderBar.tsx            # Station title, hover/focus controls, live Chicago/Zulu clock
    ├── StatusBanner.tsx         # Primary station label, flight badge, obs age, feed check age
    ├── TopMetricsGrid.tsx       # 6-column top row orchestrator
    ├── CloudsTile.tsx
    ├── VisibilityWeatherStack.tsx
    ├── WindRunwayTile.tsx       # SVG compass + runway graphic + RWY 18/36 component cards
    ├── TempDewpointStack.tsx
    ├── AltimeterDensityStack.tsx
    ├── DaylightTile.tsx
    ├── ForecastTable.tsx        # Transposed 6-hour NWS forecast table
    ├── AdvisoriesBar.tsx        # 50 NM SIGMET / G-AIRMET strip
    ├── WindsAloftTable.tsx      # 3k–10k ft MSL GFS winds aloft table
    ├── RawReportsBox.tsx        # Raw METAR + TAF pre blocks
    ├── RadarPanel.tsx           # Toolbar, AWC iframe toggle, canvas loop, pan/zoom, hover station tooltip
    └── BurnInController.tsx     # Shift, sweep, quiet hours, keyboard shortcuts (Shift+R)
```

---

### 3. Key Engineering & Migration Decisions

1. **Server Singleton Lifecycle (`src/server/bootstrap.ts`):**
   - Start background weather polling and Roku ECP scheduler once on server boot via a Nitro plugin (or lazy module singleton guarded against Vite dev HMR double-initialization using `globalThis`).
   - Add graceful `AbortController` timeouts (`20–25 s`) on `fetch` calls and mirror the existing `User-Agent: LFC-TV clubhouse display` header.
   - Expose both **API routes** (`/api/weather`, `/api/version` for external scripts/curl checks) and a **TanStack Start `createServerFn`** (`getWeatherSnapshot`) used by the `index.tsx` route loader and 30-second client refetch hook (e.g., `useEffect` interval or TanStack Query `refetchInterval: 30_000`).

2. **SSR & Hydration Safety (Critical for TanStack Start):**
   - Several calculations depend on `Date.now()`, `America/Chicago` formatting, or `localStorage`:
     - Header clock, solar day boundary, NWS forecast 6-hour window, observation age, `fresh()`, `inQuietHours()`, and `?mock=` generators.
     - `localStorage['radarZoom']` and `localStorage['sectional14']`.
   - **Solution:** Pass a canonical `serverNowMs` timestamp from the route loader for initial SSR render, synchronize to client `nowMs` inside `useEffect` (1s tick for clock, 30s tick for weather refresh), and read `localStorage` only inside `useEffect` / client state initializers after mount to eliminate hydration mismatch warnings.

3. **Decoupled Radar Canvas State (Replacing `replaceWith` Hack):**
   - The current vanilla app preserves `#radarbox` and `#radarstamp` across full `innerHTML` re-renders with `oldBox.replaceWith(...)`.
   - In React, isolate `RadarPanel` as a dedicated component whose `useEffect` frame-stitching job is keyed strictly on `[radarValidStamp, metarFetched, zoom, centerLat, centerLon, sectional, awcMode]`.
   - Store the 13 offscreen frame canvases (`HTMLCanvasElement[]`) and current frame index in `useRef` so 30s weather polls, 1s clock ticks, and 2-minute pixel shifts never interrupt or clear the active radar animation loop unless inputs actually change.
   - Guard in-flight async image tile loads with an `AbortController` / generation counter so rapid pan/zoom interactions cancel stale frame builds cleanly.

4. **Typed Configuration (`src/config/station.ts`):**
   - Externalize hardcoded `50R` and `server.py` constants into `process.env` / `.env` (with `50R` defaults) so the app is reusable across airports or environments:
     - `LFC_PORT` (default `8780` or `3000` in dev)
     - `LFC_AIRPORT_ID`, `LFC_AIRPORT_NAME`, `LFC_FIELD_ELEV_FT`, `LFC_LAT`, `LFC_LON`, `LFC_TIMEZONE`
     - `LFC_RUNWAYS` (JSON or pairs: `18:182,36:2`, preferred calm end `18`)
     - `LFC_PRIMARY_METAR_IDS`, `LFC_RADAR_METAR_IDS`, `LFC_TAF_ID`
     - `ROKU_TV_IP`, `ROKU_HDMI_INPUT`, `ROKU_PORT`, `ROKU_OFF_HOUR`, `ROKU_ON_HOUR`

5. **Cleanup Decisions to Confirm Before Implementation:**
   - **Scope of Admin / Media:** Confirm whether to drop `admin.html` / `announcements.txt` / `media/` permanently or implement a real announcement banner + uploadable media rotation in TanStack Start.
   - **Unused Open-Meteo `forecast` poll:** Either remove it to save upstream calls or leverage it for a fallback/extended daily summary.
   - **FAA VFR Sectional toggle:** Wire `toggleChart()` to a toolbar button (`Dark` / `VFR Chart`) or remove the dormant `sectional` branch.
   - **Tile Caching / Proxy:** Decide whether to keep client-direct `<img>` loading for IEM/Esri tiles or add a `/api/radar/tile/:kind/:z/:y/:x` in-memory LRU proxy on the TanStack Start server (recommended if running on unstable clubhouse Wi-Fi or deploying multiple screens).
   - **Launcher & Port Standardization:** Align `Start LFC TV.command` / kiosk script and `README.md` to one canonical port and `/api/version` check.

---

### 4. Phased Implementation Roadmap

1. **Phase 1 — Project Scaffold & Config:**
   - Initialize TanStack Start + TypeScript project, configure Node server preset, create `src/config/station.ts` and `src/types/weather.ts`.
   - Set up Vitest for pure domain tests.
2. **Phase 2 — Pure Aviation & Domain Library (`src/lib/*`):**
   - Port all math, parsing, decoding, geofencing, solar, and mock functions from `js/weather.js`, `js/utils.js`, `js/mock.js`, and `js/radar.js` (`buildBarbFeathers`).
   - Add unit tests matching current outputs (density alt, LCL, freezing alt, wind components across all 4 quadrants + calm + VRB, METAR `wxString` cases, NWS duration parsing, GFS `u/v` 350°/010° wraparound interpolation, 50 NM polygon & edge distance, NOAA solar times).
3. **Phase 3 — Server Polling & Roku Scheduler (`src/server/*`, `src/routes/api/*`):**
   - Implement background cache service with per-feed intervals, `204` GeoJSON handling, error retention, and startup bootstrap.
   - Port Roku ECP scheduler (`PowerOff` / `PowerOn` + HDMI input normalization).
   - Expose `/api/weather` and `/api/version` routes plus TanStack Start server functions.
4. **Phase 4 — Core Dashboard UI (`src/routes/index.tsx`, `src/components/*`):**
   - Port `css/styles.css` and build all top-grid tiles, status banner, 6-hour forecast table, advisories bar, winds aloft table, and raw reports section.
   - Verify exact layout fit (`100dvh`, zero scrollbars) at `1920×1080` and `1280×720` across live data and `?mock=ifr|gusty|storm`.
5. **Phase 5 — Interactive Radar Panel (`RadarPanel.tsx`):**
   - Implement canvas tile stitcher, range rings, wind barbs, station dots/labels, 13-frame loop, drag-to-pan, zoom persistence, station hover tooltip, AWC iframe toggle, expand timeout (`60 s`), and idle reset (`5 min`).
6. **Phase 6 — Burn-In Protection & Kiosk Polish (`BurnInController.tsx`):**
   - Port `css/burnin.css`, 2-minute pixel shift, 30-minute sweep (`Shift+R`, idle grace), and `22:00–07:00` quiet-hours + manual sleep with 15-minute wake snooze.
   - Update `Start LFC TV.command` (or systemd/kiosk launcher) to build/start the TanStack Start server and open the canonical port.
