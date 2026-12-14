# LFC TV v2.0 — TanStack Start

Clubhouse aviation weather & regional radar display for **Lockhart Municipal Airport (`50R`, 532' MSL)** built with **TanStack Start**, **React**, **TypeScript**, and **Nitro**.

Run `./scripts/setup.sh` to install dependencies, build, and enable the clubhouse `launchd` service (or run `pnpm build && pnpm start` directly) to serve on `http://127.0.0.1:8780`. Nearby observations and model estimates are informational only — obtain an official weather briefing before flight.

## Development & Scripts

- `pnpm dev`: Start Vite + Nitro dev server on `http://127.0.0.1:8780`
- `pnpm dev:worker`: Start both the Cloudflare Worker (`http://127.0.0.1:8787`) and Vite (`http://127.0.0.1:8780`) with `VITE_API_BASE` pointed at the local Worker
- `pnpm build`: Build client, SSR, and Nitro Node server (`.output/server/index.mjs`)
- `pnpm build:static`: Build pure static SPA bundle (`dist/client/`) without Nitro/SSR (set `VITE_API_BASE` to the Worker URL)
- `pnpm start`: Run production Nitro server (`HOST=127.0.0.1 PORT=8780`)
- `pnpm typecheck`: Run TypeScript (`tsc --noEmit`)
- `pnpm test`: Run Vitest unit tests
- `pnpm worker:dev` / `pnpm worker:deploy` / `pnpm worker:typecheck`: Run Wrangler dev, deploy, or typecheck inside `worker/`

Append `?mock=lifr`, `?mock=ifr`, `?mock=mvfr`, `?mock=gusty`, or `?mock=storm` to preview deterministic weather scenarios without relying on live feeds.

The original Python/vanilla-JS prototype is archived under `legacy/`.

## Cloudflare Deployment (Static Pages + Worker Proxy)

LFC TV can also be hosted as a static SPA on **Cloudflare Pages** backed by an edge-cached **Cloudflare Worker** (`worker/`):

- **Site**: `https://weather.lockhartflyingclub.org` (`50r-weather.pages.dev`)
- **API Proxy Worker**: `https://lfc-tv-proxy.lockhartflyingclub.workers.dev`
  - `/api/weather`: caches AWC `metar`, `taf`, `airsigmet`, and `gairmet` at the edge for 5 minutes (`max-age=300`)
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

### Auto-Deploy on `git push`
Pushing to `main` triggers GitHub Actions using the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets:
- [.github/workflows/deploy-worker.yml](.github/workflows/deploy-worker.yml): typechecks and deploys `worker/` when `worker/**` changes.
- [.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml): runs `pnpm typecheck && pnpm test && pnpm build:static` and deploys `dist/client` to the `50r-weather` Pages project.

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

## Clubhouse MacBook Pro Setup (launchd + 6-Hour Auto-Update)

Use [scripts/setup.sh](scripts/setup.sh) and the `launchd` templates under `deploy/launchd/` to keep LFC TV running on port `8780` automatically and pull updates from `https://github.com/wuputah/50r-weather` every 6 hours.

### 1. Prerequisites
On the clubhouse MacBook Pro (macOS):

1. **Xcode Command Line Tools** (`git` and `python3`):
   ```bash
   xcode-select --install
   ```
2. **Homebrew** (if not already installed — see https://brew.sh) or **`mise`**:
   - If Homebrew (or `mise`) is installed, `./scripts/setup.sh` automatically installs **Node.js 24** (`>= 22.12`) and **`pnpm`** if missing.

### 2. Run Setup
In the directory where you checked out `https://github.com/wuputah/50r-weather`:

```bash
cd /path/to/50r-weather
./scripts/setup.sh
```

`scripts/setup.sh` will:
1. Verify Xcode Command Line Tools (`git`, `python3`), **Node.js** (`>= 22.12`, installing `node@24` via Homebrew or `mise` if needed), and **`pnpm`**.
2. Install npm packages (`pnpm install --frozen-lockfile`) and build the production bundle (`pnpm build`).
3. Create a starter `.env.local` (if neither `.env` nor `.env.local` exists) for optional clubhouse settings like `ROKU_TV_IP` and `ROKU_HDMI_INPUT` without touching git-tracked files.
4. Render and validate (`plutil -lint`) two per-user LaunchAgents into `~/Library/LaunchAgents/`, load them into `gui/$(id -u)`, and verify `http://127.0.0.1:8780/api/version`:
   - **`com.lockhartflyingclub.lfc-tv`** ([deploy/launchd/com.lockhartflyingclub.lfc-tv.plist](deploy/launchd/com.lockhartflyingclub.lfc-tv.plist)): Runs `scripts/run-lfc-tv.sh` at login (`RunAtLoad`) and restarts `.output/server/index.mjs` if it exits (`KeepAlive`).
   - **`com.lockhartflyingclub.lfc-tv-updater`** ([deploy/launchd/com.lockhartflyingclub.lfc-tv-updater.plist](deploy/launchd/com.lockhartflyingclub.lfc-tv-updater.plist)): Runs `scripts/update-lfc-tv.sh` at login and every 6 hours (`StartInterval = 21600`). It fetches `https://github.com/wuputah/50r-weather.git`, fast-forwards if new commits exist, runs `pnpm install --frozen-lockfile` when `package.json`/`pnpm-lock.yaml` changes, rebuilds via `pnpm build`, and restarts `com.lockhartflyingclub.lfc-tv` (`launchctl kickstart -k`) **only** when an update was downloaded.

*(If you edit `.env.local` afterward, restart the service so it picks up the changes: `launchctl kickstart -k "gui/$(id -u)/com.lockhartflyingclub.lfc-tv"`.)*

### 3. Managing Services & Logs
- **Check service status:**
  ```bash
  launchctl print "gui/$(id -u)/com.lockhartflyingclub.lfc-tv"
  launchctl print "gui/$(id -u)/com.lockhartflyingclub.lfc-tv-updater"
  ```
- **Watch logs:**
  ```bash
  tail -f ~/Library/Logs/LFC-TV/lfc-tv.log ~/Library/Logs/LFC-TV/lfc-tv-updater.log
  ```
- **Restart the server manually:**
  ```bash
  launchctl kickstart -k "gui/$(id -u)/com.lockhartflyingclub.lfc-tv"
  ```
- **Run an update check manually (or update & restart from Finder):**
  Double-click `Update LFC TV.command`, or run:
  ```bash
  ./scripts/update-lfc-tv.sh          # restart only if updated
  ./scripts/update-lfc-tv.sh --restart # always restart afterward
  ```
- **Unload / disable both services:**
  ```bash
  launchctl bootout "gui/$(id -u)/com.lockhartflyingclub.lfc-tv"
  launchctl bootout "gui/$(id -u)/com.lockhartflyingclub.lfc-tv-updater"
  ```

#### Optional `cron` alternative for updates
`launchd` (`com.lockhartflyingclub.lfc-tv-updater`) is preferred on macOS because it catches missed runs after sleep/wake. If you prefer `cron` for the 6-hour pull instead, unload `com.lockhartflyingclub.lfc-tv-updater` above and add an entry with `crontab -e`:

```cron
0 */6 * * * /bin/bash /path/to/50r-weather/scripts/update-lfc-tv.sh >> "$HOME/Library/Logs/LFC-TV/lfc-tv-updater.log" 2>&1
```

### 4. Start Automatically on Power-On / Startup
Because user `LaunchAgents` and the browser display require an active user session:

1. **Enable Automatic Login:** *System Settings → Users & Groups → Automatically log in as* → select the clubhouse user account.
2. **Keep the Mac Awake on AC Power:** In *System Settings → Battery / Energy*, enable **Prevent automatic sleeping on power adapter when the display is off**, and enable **Start up automatically after a power failure** if shown for your Mac hardware. Keep the MacBook Pro connected to AC power.
3. **Auto-Open the Dashboard in the Browser at Login:** Set your browser's **On Startup** page to `http://127.0.0.1:8780/` and add the browser to *System Settings → General → Login Items*, then put the browser window in fullscreen (`Control+Command+F`) on the TV display.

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
