# LFC TV v2.0 — TanStack Start

Clubhouse aviation weather & regional radar display for **Lockhart Municipal Airport (`50R`, 532' MSL)** built with **TanStack Start**, **React**, **TypeScript**, and **Nitro**.

Double-click `Start LFC TV.command` (or run `pnpm build && pnpm start`) to serve on `http://127.0.0.1:8780`. Nearby observations and model estimates are informational only — obtain an official weather briefing before flight.

## Development & Scripts

- `pnpm dev`: Start Vite dev server on `http://127.0.0.1:8780`
- `pnpm build`: Build client, SSR, and Nitro Node server (`.output/server/index.mjs`)
- `pnpm start`: Run production Nitro server (`HOST=127.0.0.1 PORT=8780`)
- `pnpm typecheck`: Run TypeScript (`tsc --noEmit`)
- `pnpm test`: Run Vitest unit tests

Append `?mock=lifr`, `?mock=ifr`, `?mock=mvfr`, `?mock=gusty`, or `?mock=storm` to preview deterministic weather scenarios without relying on live feeds.

The original Python/vanilla-JS prototype is archived under `legacy/`.

## ADS-B Traffic Overlay (Optional Config)

Live ADS-B traffic within 50 NM of `50R` defaults to **adsb.fi** (`https://opendata.adsb.fi/api/v3/lat/29.8503/lon/-97.6724/dist/50`) proxied via `/api/traffic` while the display is awake and traffic is enabled:

- `ADSB_API_URL`: Override upstream JSON endpoint (supports `adsb.fi` v3, ADSBx v2, or a local `readsb`/`dump1090` `aircraft.json` URL).
- `ADSB_API_KEY`: Optional `x-api-key` header if switching to a keyed provider.
- `ADSB_POLL_MS`: Server cache TTL / minimum poll interval in ms (defaults to `8000`, enforced minimum `1500`).

## Roku TV Automatic Power Schedule (Optional)

The Nitro server plugin can turn a Roku TV off at 10:00 PM CT and back on at 7:00 AM CT over the local network using Roku ECP (port `8060`).

### 1. Environment variables
- `ROKU_TV_IP`: Roku TV's local IP address (e.g. `192.168.1.50`). Leave unset/empty to disable.
- `ROKU_HDMI_INPUT`: Optional HDMI input selected on wake (e.g. `HDMI1`, `HDMI2`, `1`, or `InputHDMI1`).
- `ROKU_PORT`: Defaults to `8060`.
- `ROKU_TIMEZONE`: Defaults to `America/Chicago`.
- `ROKU_OFF_HOUR` / `ROKU_ON_HOUR`: Defaults to `22` (10:00 PM) and `7` (7:00 AM).

### 2. One-time settings on the Roku TV
Ensure the Roku TV is on the same local network as the Mac (a static IP / router DHCP reservation is recommended), then enable:

- **Settings → System → Advanced system settings → Control by mobile apps → Enabled**
- **Settings → System → Power → Fast TV Start → Enabled** *(required so the TV stays reachable for the 7:00 AM `PowerOn` command)*
- **Settings → System → Power → Power on →** select the HDMI input the Mac is connected to
