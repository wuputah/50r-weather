# LFC TV v2.0 — TanStack Start

Clubhouse aviation weather & regional radar display for **Lockhart Municipal Airport (`50R`, 532' MSL)** built with **TanStack Start**, **React**, **TypeScript**, and **Nitro**.

Run `pnpm dev` (or `pnpm dev:worker` with the local Cloudflare Worker) for local development, or `pnpm build && pnpm start` to serve on `http://127.0.0.1:8780`. Nearby observations and model estimates are informational only — obtain an official weather briefing before flight.

## Development & Scripts

- `pnpm dev`: Start Vite + Nitro dev server on `http://127.0.0.1:8780`
- `pnpm dev:worker`: Start both the Cloudflare Worker (`http://127.0.0.1:8787`) and Vite (`http://127.0.0.1:8780`) with `VITE_API_BASE` pointed at the local Worker
- `pnpm build`: Build client, SSR, and Nitro Node server (`.output/server/index.mjs`)
- `pnpm build:static`: Build pure static SPA bundle (`dist/client/`) without Nitro/SSR (set `VITE_API_BASE` to the Worker URL)
- `pnpm start`: Run production Nitro server (`HOST=127.0.0.1 PORT=8780`)
- `pnpm typecheck`: Run TypeScript (`tsc --noEmit`)
- `pnpm test`: Run Vitest unit tests
- `pnpm worker:dev` / `pnpm worker:deploy` / `pnpm worker:typecheck`: Run Wrangler dev, deploy, or typecheck inside `worker/`

Append `?mock=lifr`, `?mock=ifr`, `?mock=mvfr`, `?mock=vfr`, `?mock=calm`, `?mock=gusty`, or `?mock=storm` to preview deterministic weather scenarios without relying on live feeds. See [FEATURES.md](FEATURES.md) for a full feature summary.

## Cloudflare Deployment (Static Pages + Worker Proxy)

LFC TV can also be hosted as a static SPA on **Cloudflare Pages** backed by an edge-cached **Cloudflare Worker** (`worker/`):

- **Site**: `https://weather.lockhartflyingclub.org` (`50r-weather.pages.dev`)
- **Weather Snapshot (R2 + CDN)**: `https://data.weather.lockhartflyingclub.org/weather.json`
  - Refreshed every 5 minutes (`*/5 * * * *`) by the Worker's Cron Trigger from AWC's `metars.cache.csv` plus TAF, SIGMET, AIRMET, and TFR feeds, with per-feed fallback to the previous R2 snapshot on transient failures.
- **API Proxy Worker**: `https://lfc-tv-proxy.lockhartflyingclub.workers.dev`
  - `/api/weather`: serves the latest `weather.json` snapshot directly from R2 (compatibility endpoint & local dev)
  - `/api/traffic`: caches ADS-B traffic (via FlyItalyADSB in [worker/wrangler.toml](worker/wrangler.toml)) at the edge for 10 seconds (`max-age=10`)

### Local Worker Development
1. Install Worker dependencies once:
   ```bash
   pnpm --dir worker install
   ```
2. Create `worker/.dev.vars` (gitignored) with your ADS-B API key:
   ```ini
   ADSB_API_KEY=your-flyitalyadsb-key
   ```
3. Run both the Worker and frontend from the base folder:
   ```bash
   pnpm dev:worker
   ```
   To manually trigger the Worker's Cron refresh locally, run:
   ```bash
   curl "http://127.0.0.1:8787/cdn-cgi/local/scheduled"
   ```

### Auto-Deploy on `git push`
Pushing to `main` triggers GitHub Actions using the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets:
- [.github/workflows/deploy-worker.yml](.github/workflows/deploy-worker.yml): typechecks and deploys `worker/` when `worker/**` changes.
- [.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml): runs `pnpm typecheck && pnpm test && pnpm build:static` and deploys `dist/client` to the `50r-weather` Pages project.

### Clubhouse Display Launcher (macOS)
Double-click [Open LFC TV.command](Open%20LFC%20TV.command) (or add it to *System Settings → General → Login Items*) to launch `https://weather.lockhartflyingclub.org/` in Chrome app + fullscreen mode and externally reload the tab every hour (`LFC_TV_RELOAD_INTERVAL_SEC`, default `3600`) in case a deployment or network issue occurs.

## ADS-B Traffic Overlay (Optional Config)

Live ADS-B traffic within 50 NM of `50R` defaults to **adsb.fi** (`https://opendata.adsb.fi/api/v3/lat/29.8503/lon/-97.6724/dist/50`) when running on Nitro, or **FlyItalyADSB** (`api.flyitalyadsb.com`) on the Cloudflare Worker, proxied via `/api/traffic` while the display is awake and traffic is enabled:

- `ADSB_API_URL`: Override upstream JSON endpoint (supports `adsb.fi` v3, ADSBx v2, FlyItalyADSB v2, or a local `readsb`/`dump1090` `aircraft.json` URL).
- `ADSB_API_KEY`: Optional `X-API-Key` header if using a keyed provider (for the Worker, set via `pnpm --dir worker exec wrangler secret put ADSB_API_KEY`).
- `ADSB_POLL_MS`: Server cache TTL / minimum poll interval in ms (defaults to `10000`, enforced minimum `1500`).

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

## Windows PC Server Setup (Docker or Native Node + 6-Hour Auto-Update)

If you host LFC TV on a Windows PC on the clubhouse LAN and point an older MacBook Pro (or other display) at `http://<windows-pc-ip>:8780/` in a browser, use [compose.yaml](compose.yaml) and the PowerShell scripts under `scripts/windows/`:

### 1. Run Setup (PowerShell)
From the repository directory (run PowerShell as **Administrator** if you want the setup script to add the Windows Firewall rule for TCP port `8780` automatically):

- **Docker Desktop mode (recommended):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\windows\setup.ps1 -Mode docker
  ```
- **Native Node.js mode (no Docker VM; requires Node `>= 22.12` and `pnpm`):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\windows\setup.ps1 -Mode node
  ```

`scripts/windows/setup.ps1` will:
1. Verify prerequisites (`git`, plus `docker` or `node`/`pnpm`) and create a starter `.env.local` if missing.
2. Start the server (`docker compose up -d --build` in `docker` mode, or build `.output` and register the `LFC-TV` Task Scheduler task in `node` mode).
3. Register a `LFC-TV-Updater` Task Scheduler task that runs at login and every 6 hours, calling `scripts/windows/update-lfc-tv.ps1` to fast-forward from `https://github.com/wuputah/50r-weather.git` and rebuild/restart only when new commits are found.
4. Add (when elevated) the inbound Windows Firewall rule for TCP port `8780` on Private networks, verify `http://127.0.0.1:8780/api/version`, and print the LAN URL(s) to open from the display machine.

### 2. Managing & Updating on Windows
- **Check for updates manually:**
  ```powershell
  .\scripts\windows\update-lfc-tv.ps1 -Mode docker            # or -Mode node
  .\scripts\windows\update-lfc-tv.ps1 -Mode docker -Restart   # force container/task restart
  ```
- **View logs:**
  - Updater log: `%LOCALAPPDATA%\LFC-TV\lfc-tv-updater.log`
  - Server logs: `docker logs -f lfc-tv` (`docker` mode) or `%LOCALAPPDATA%\LFC-TV\lfc-tv.log` (`node` mode)
- **After editing `.env.local`:**
  - Docker mode: `docker compose up -d --force-recreate`
  - Node mode: `Stop-ScheduledTask -TaskName LFC-TV; Start-ScheduledTask -TaskName LFC-TV`

## Ubuntu WSL2 / Linux Docker Setup (No Docker Desktop)

See [WSL.md](WSL.md) for the full Windows + Ubuntu WSL2 walkthrough (mirrored networking, firewall rule, `WSL-KeepAlive`, and running a second app). Quick summary:

1. **Enable `systemd` inside Ubuntu WSL** (`/etc/wsl.conf`):
   ```ini
   [boot]
   systemd=true
   ```
   Then run `wsl --shutdown` in PowerShell and reopen Ubuntu.
2. **Install Docker Engine** (inside Ubuntu) using Docker's official repository (`docker-ce` + `docker-compose-plugin`), add your user to the `docker` group (`sudo usermod -aG docker $USER`), and log back in.
3. **Clone inside the Linux filesystem** (not `/mnt/c/...`, for fast I/O) and run setup:
   ```bash
   git clone https://github.com/wuputah/50r-weather.git ~/lfc-tv
   cd ~/lfc-tv
   ./scripts/linux/setup-docker.sh
   ```
   `scripts/linux/setup-docker.sh` creates `.env.local` if missing, builds and starts the container (`compose.yaml`), installs a 6-hour `cron` job running `scripts/linux/update-docker.sh`, and verifies `http://127.0.0.1:8780/api/version`.
4. **Windows host networking & keep-alive (WSL2):**
   - On Windows 11 (22H2+), add `networkingMode=mirrored` under `[wsl2]` in `%UserProfile%\.wslconfig` so LAN devices can reach port `8780` directly, and allow TCP `8780` in Windows Firewall. (On Windows 10, forward port `8780` with `netsh interface portproxy`.)
   - Keep WSL2 running on boot by creating a Windows Task Scheduler **At startup** task that runs `wsl.exe -d Ubuntu -- sleep infinity` (hidden).
