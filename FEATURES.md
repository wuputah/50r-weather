# LFC TV — Implemented Features

Single-screen (`100dvh`) clubhouse aviation weather, regional radar, and ADS-B traffic kiosk dashboard for **Lockhart Municipal Airport (`50R`, 532' MSL)**, Lockhart, Texas.

---

## 1. Airport & Safety Posture
- **Field**: `50R · LOCKHART MUNICIPAL · 532' MSL` (`29.8503°N, -97.6724°W`, `America/Chicago` timezone).
- **Runways**: `18 / 36` (`182°` / `002°` true), with `RWY 18` marked `PREFERRED` in calm/variable winds.
- **METAR Fallback**: `50R` has no on-field AWOS/ASOS; surface metrics fall back in priority order across `KHYI` (San Marcos) → `KAUS` (Austin-Bergstrom) → `KBAZ` (New Braunfels).
- **Observation & Feed Freshness**: Status banner displays reporting station, flight-category pill, observation age (`>45 min` amber, `>60 min` red), and feed check age. Computed estimates are explicitly prefixed (`Est. density alt`, `Est. cloud base`, `Est. freezing alt`), and a persistent footer disclaimer reminds pilots to obtain an official weather briefing before flight.

---

## 2. Dashboard Layout & Metrics
- **Header Bar** ([src/components/HeaderBar.tsx](src/components/HeaderBar.tsx)): Airport title, live 1-second local + Zulu clock, and hover/focus-revealed display controls (`Screen Refresh` / `Shift+R`, `Sleep Screen`).
- **Top Metrics Grid** ([src/components/TopMetricsGrid.tsx](src/components/TopMetricsGrid.tsx)):
  - **Clouds**: Sorted cloud layers (`FEW`/`SCT`/`BKN`/`OVC`/`OVX`/`VV` with `CB`/`TCU` suffix), highlighted `Ceiling` card for the lowest ceiling layer, and clear-sky fallback (`CLR`/`SKC`/`NSC`/`NCD`/`CAVOK`).
  - **Visibility & Present Weather**: Visibility in SM plus conditional decoded plain-English METAR weather (`wxString`, e.g., `-RA BR` → `Light rain, mist`) via [src/lib/wxDecode.ts](src/lib/wxDecode.ts).
  - **Wind & Runway Analysis**: SVG compass rose (`10°`/`30°` ticks) with runway `18/36` orientation, color-coded wind arrow, and per-runway headwind/tailwind, crosswind (`from left`/`from right`), gust breakdown, and `FAVORED` / `PREFERRED` tags.
  - **Temp & Dewpoint**: `°C` and `°F`, dewpoint spread, estimated freezing altitude (`MSL`, hidden above `18,000 ft`), and estimated LCL cloud base (`MSL`).
  - **Altimeter & Density Altitude**: Altimeter (`inHg`) with 3-hour barometric trend (`↑`/`↓`/`→`/`Steady (3h)`), plus humid virtual-temperature density altitude (`ft MSL`).
  - **Daylight** ([src/lib/solar.ts](src/lib/solar.ts)): Client-calculated `Civil dawn`, `Sunrise`, `Sunset`, and `Civil dusk`.
- **NWS 6-Hour Forecast** ([src/components/ForecastSection.tsx](src/components/ForecastSection.tsx)): Hourly table for the next 6 whole hours showing ceiling, visibility, wind direction/speed/gusts, precip %, thunder %, temperature, and derived flight category.
- **Aviation Advisories · 50 NM** ([src/components/AdvisoriesSection.tsx](src/components/AdvisoriesSection.tsx), [src/lib/advisories.ts](src/lib/advisories.ts)): Active `SIGMET`s and `G-AIRMET`s intersecting or within `50 NM` of `50R` (filtering expired SIGMETs and `FZL` line features), with incomplete-coverage warnings when feeds fail.
- **Winds Aloft · GFS / MSL** ([src/components/WindsAloftSection.tsx](src/components/WindsAloftSection.tsx)): Vector-interpolated winds (`°T`, `kt`, `°C`) at `3,000`, `6,000`, `8,000`, `9,000`, and `10,000 ft MSL`.
- **Raw Reports** ([src/components/RawReportsSection.tsx](src/components/RawReportsSection.tsx)): Raw METAR (`rawOb`) and `KAUS` TAF.

---

## 3. Interactive Regional Radar & ADS-B Traffic Map
Implemented across [src/components/RadarPanel.tsx](src/components/RadarPanel.tsx), [src/lib/radarRenderer.ts](src/lib/radarRenderer.ts), [src/lib/radarMath.ts](src/lib/radarMath.ts), and [src/lib/radarTileCache.ts](src/lib/radarTileCache.ts):

- **Animated NEXRAD Radar**: 13-frame (`60 min`) IEM USCOMP-N0Q radar loop (`700 ms`/frame, Play/Pause) over Esri Dark Gray Canvas base tiles with fallback tile pyramid caching.
- **SIGMET Polygons**: Active SIGMET polygons drawn on the map in dark red (`#8b0000` border, `rgba(139, 0, 0, 0.09)` fill) with hover tooltips showing hazard/severity, altitude levels, and valid window.
- **Regional Stations & Wind Barbs**: 150 NM radius METAR stations (plus prioritized `RADAR_AIRPORTS`) plotted with flight-category dots, 2-pass outlined vector wind barbs (white sustained, red gust deltas, calm rings), and non-overlapping label placement.
- **ADS-B Traffic Overlay** ([src/lib/traffic.ts](src/lib/traffic.ts), [src/hooks/useTraffic.ts](src/hooks/useTraffic.ts)):
  - Live aircraft within `50 NM` of `50R` (polled every `10 s`, dead-reckoned every `700 ms` between polls).
  - Altitude filter toggle (`≤ 12k'` vs `All Alt`), directional aircraft glyphs, non-overlapping callsign/type/altitude labels, and hover tooltips (callsign, registration, type, altitude/vertical rate, GS, track, squawk).
  - Displays the latest radar frame underneath traffic when in Traffic mode.
- **Auto-Cycle & Controls**: 30s Radar / 30s Traffic auto-cycle (with 6s traffic prefetch), drag/inertia pan, cursor-anchored wheel/pinch/button zoom (`5–12`, `localStorage` persistence), keyboard pan/zoom/home (`0`/`Home`), `25/50/100 NM` range rings, Expand/Back (`5 min` idle auto-collapse), and embedded NOAA AWC GFA `<iframe>` mode.

---

## 4. Burn-In Protection, Hardware Control & Mock Modes
- **OLED/LCD Burn-In Protection** ([src/hooks/useBurnIn.ts](src/hooks/useBurnIn.ts)):
  - Periodic `±6 px` pixel shift every `2 min`.
  - `12 s` diagonal color/luma sweep every `30 min` (or `Shift+R`).
  - Quiet-hours auto-sleep (`22:00`–`07:00` `America/Chicago`) and manual `Sleep Screen` overlay (pauses ADS-B traffic and auto-cycle; pointer/key wakes and snoozes for `15 min`).
- **Roku TV ECP Power Scheduler** ([src/server/rokuScheduler.ts](src/server/rokuScheduler.ts)): Optional local-network HTTP control (`PowerOff`, `PowerOn`, HDMI input selection) when running the Nitro server.
- **Mock Scenarios** ([src/lib/mock.ts](src/lib/mock.ts)): `?mock=lifr`, `?mock=ifr`, `?mock=mvfr`, `?mock=vfr`, `?mock=calm`, `?mock=gusty`, and `?mock=storm`.

---

## 5. Architecture & Deployment Modes
- **Client-Direct Feeds** ([src/lib/clientWeather.ts](src/lib/clientWeather.ts)): NWS grid forecast (`api.weather.gov`), IEM NEXRAD metadata & tiles (`mesonet.agron.iastate.edu`), Open-Meteo winds aloft (`api.open-meteo.com`), and Esri base map tiles (`server.arcgisonline.com`).
- **Two Supported Backends**:
  1. **Cloudflare Pages + Worker Proxy** (`weather.lockhartflyingclub.org` / `50r-weather.pages.dev` + `worker/`): Edge-cached Worker (`lfc-tv-proxy`) proxying AWC feeds (`5 min` TTL) and FlyItalyADSB (`10 s` TTL), auto-deployed via GitHub Actions (`.github/workflows/deploy-worker.yml`, `.github/workflows/deploy-pages.yml`), with [Open LFC TV.command](Open%20LFC%20TV.command) for Chrome app-mode kiosk launch and hourly external reload.
  2. **Self-Hosted Nitro / Node / Docker** (`src/server/`): Long-lived Node server (`pnpm build && pnpm start`, Docker `compose.yaml`, Windows/WSL2 scripts) for clubhouse LAN hosting with in-memory AWC/ADS-B caching and Roku TV scheduling.
