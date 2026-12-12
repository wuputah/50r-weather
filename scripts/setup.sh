#!/bin/bash
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Error: scripts/setup.sh is intended for macOS (launchd)." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PLIST_SRC_DIR="$REPO_DIR/deploy/launchd"
AGENTS_DIR="$HOME/Library/LaunchAgents"
LOG_DIR="$HOME/Library/Logs/LFC-TV"
UID_NUM="$(id -u)"

cd "$REPO_DIR"

step() {
  printf '\n==> %s\n' "$*"
}

node_meets_min_version() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const [maj, min] = process.versions.node.split(".").map(Number); process.exit(maj > 22 || (maj === 22 && min >= 12) ? 0 : 1);'
}

load_env() {
  # shellcheck source=./env.sh
  . "$SCRIPT_DIR/env.sh"
}

step "Checking Xcode Command Line Tools (git & python3)"
if ! command -v git >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
  echo "Xcode Command Line Tools are required. Launching installer..."
  xcode-select --install || true
  echo "Finish the Xcode Command Line Tools installation prompt, then re-run ./scripts/setup.sh." >&2
  exit 1
fi

load_env

step "Checking Node.js (>= 22.12) and pnpm"
if ! node_meets_min_version; then
  if command -v mise >/dev/null 2>&1; then
    echo "Installing Node toolchain via mise..."
    mise install
  elif command -v brew >/dev/null 2>&1; then
    echo "Installing node@24 via Homebrew..."
    brew install node@24
  else
    echo "Error: Node.js >= 22.12 is required and neither mise nor Homebrew is installed." >&2
    echo "Install Homebrew from https://brew.sh (then re-run ./scripts/setup.sh), or install Node 24 from https://nodejs.org/." >&2
    exit 1
  fi
  load_env
fi

if ! node_meets_min_version; then
  echo "Error: Node.js >= 22.12 is still not active (found: $(node -v 2>/dev/null || echo 'none'))." >&2
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing pnpm via Homebrew..."
    brew install pnpm
  elif command -v corepack >/dev/null 2>&1; then
    echo "Enabling pnpm via Corepack..."
    corepack enable pnpm
  else
    echo "Error: pnpm not found. Install it via 'brew install pnpm' or 'npm install -g pnpm'." >&2
    exit 1
  fi
  load_env
fi

echo "Using git:  $(git --version)"
echo "Using node: $(node -v)"
echo "Using pnpm: $(pnpm -v)"

step "Installing npm dependencies and building production server"
pnpm install --frozen-lockfile
pnpm build

if [ ! -f "$REPO_DIR/.env" ] && [ ! -f "$REPO_DIR/.env.local" ]; then
  step "Creating starter .env.local (optional clubhouse settings)"
  cat <<'EOF' > "$REPO_DIR/.env.local"
# Optional LFC TV clubhouse configuration (not tracked by git).
# Uncomment and edit as needed, then restart with:
#   launchctl kickstart -k "gui/$(id -u)/com.lockhartflyingclub.lfc-tv"

# ROKU_TV_IP=192.168.1.50
# ROKU_HDMI_INPUT=HDMI1
# ADSB_API_URL=https://opendata.adsb.fi/api/v3/lat/29.8503/lon/-97.6724/dist/50
EOF
  echo "Created $REPO_DIR/.env.local"
fi

step "Installing and starting launchd services"
chmod +x "$REPO_DIR/scripts/env.sh" "$REPO_DIR/scripts/run-lfc-tv.sh" "$REPO_DIR/scripts/update-lfc-tv.sh" "$REPO_DIR/scripts/setup.sh"
mkdir -p "$AGENTS_DIR" "$LOG_DIR"

install_agent() {
  local filename="$1"
  local label="${filename%.plist}"
  local src="$PLIST_SRC_DIR/$filename"
  local dest="$AGENTS_DIR/$filename"

  if [ ! -f "$src" ]; then
    echo "Error: missing plist template $src" >&2
    exit 1
  fi

  python3 - "$src" "$dest" "$REPO_DIR" "$LOG_DIR" <<'PY'
import pathlib, sys
src, dest, repo_dir, log_dir = sys.argv[1:5]
text = pathlib.Path(src).read_text(encoding="utf-8")
text = text.replace("__REPO_DIR__", repo_dir).replace("__LOG_DIR__", log_dir)
pathlib.Path(dest).write_text(text, encoding="utf-8")
PY

  plutil -lint "$dest" >/dev/null
  launchctl bootout "gui/$UID_NUM/$label" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$UID_NUM" "$dest"
  echo "Loaded $dest"
}

install_agent "com.lockhartflyingclub.lfc-tv.plist"
install_agent "com.lockhartflyingclub.lfc-tv-updater.plist"

load_env
HOST_CHECK="${HOST:-127.0.0.1}"
PORT_CHECK="${PORT:-8780}"
APP_URL="http://${HOST_CHECK}:${PORT_CHECK}/"

step "Verifying LFC TV server health at ${APP_URL}api/version"
ready=0
for _ in {1..20}; do
  if curl -fsS "${APP_URL}api/version" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done

if [ "$ready" -eq 1 ]; then
  echo "Server is healthy at $APP_URL"
else
  echo "Warning: server did not respond yet at ${APP_URL}api/version. Check logs in $LOG_DIR." >&2
fi

cat <<EOF

Setup complete!

Service logs:  $LOG_DIR
Status check:  launchctl print "gui/$UID_NUM/com.lockhartflyingclub.lfc-tv"

Remaining macOS settings on the clubhouse MacBook Pro (one-time):
  1. System Settings -> Users & Groups -> Automatically log in as this user.
  2. System Settings -> Battery / Energy -> Prevent automatic sleeping on power
     adapter when the display is off (and enable Start up automatically after
     a power failure if available).
  3. Set your browser's startup page to $APP_URL and add the browser to
     System Settings -> General -> Login Items (fullscreen with Control+Command+F).
EOF
