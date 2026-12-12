#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
LOG_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/lfc-tv"
CRON_TAG="# lfc-tv-docker-updater"

cd "$REPO_DIR"

step() {
  printf '\n==> %s\n' "$*"
}

step "Checking prerequisites (git, docker, docker compose)"
for cmd in git docker curl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: '$cmd' is not installed. Install it first (e.g. sudo apt-get update && sudo apt-get install -y git curl)." >&2
    exit 1
  fi
done

if ! docker compose version >/dev/null 2>&1; then
  echo "Error: 'docker compose' plugin not found. Install Docker Engine + docker-compose-plugin." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Error: cannot connect to Docker daemon." >&2
  echo "If on Ubuntu WSL, ensure systemd=true is in /etc/wsl.conf and run: sudo usermod -aG docker \$USER" >&2
  exit 1
fi

if [ ! -f "$REPO_DIR/.env" ] && [ ! -f "$REPO_DIR/.env.local" ]; then
  step "Creating starter .env.local (optional clubhouse settings)"
  cat <<'EOF' > "$REPO_DIR/.env.local"
# Optional LFC TV clubhouse configuration (not tracked by git).
# Uncomment and edit as needed, then recreate the container:
#   docker compose up -d --force-recreate

# ROKU_TV_IP=192.168.1.50
# ROKU_HDMI_INPUT=HDMI1
# ADSB_API_URL=https://opendata.adsb.fi/api/v3/lat/29.8503/lon/-97.6724/dist/50
EOF
  echo "Created $REPO_DIR/.env.local"
fi

chmod +x "$SCRIPT_DIR/setup-docker.sh" "$SCRIPT_DIR/update-docker.sh"

step "Building and starting LFC TV container"
docker compose up -d --build

step "Installing 6-hour auto-update cron job"
mkdir -p "$LOG_DIR"
CRON_CMD="/bin/bash \"$REPO_DIR/scripts/linux/update-docker.sh\" >> \"$LOG_DIR/updater.log\" 2>&1"
CRON_LINE="0 */6 * * * $CRON_CMD $CRON_TAG"

if command -v crontab >/dev/null 2>&1; then
  EXISTING_CRON="$(crontab -l 2>/dev/null || true)"
  FILTERED_CRON="$(printf '%s\n' "$EXISTING_CRON" | grep -v "$CRON_TAG" || true)"
  {
    [ -n "$FILTERED_CRON" ] && printf '%s\n' "$FILTERED_CRON"
    printf '%s\n' "$CRON_LINE"
  } | crontab -
  echo "Installed cron entry: $CRON_LINE"
else
  echo "Warning: 'crontab' not found; install cron and add: $CRON_LINE" >&2
fi

step "Verifying LFC TV server health at http://127.0.0.1:8780/api/version"
ready=0
for _ in {1..30}; do
  if curl -fsS "http://127.0.0.1:8780/api/version" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done

if [ "$ready" -eq 1 ]; then
  echo "Server is healthy at http://127.0.0.1:8780/"
else
  echo "Warning: server did not respond yet. Check: docker logs lfc-tv" >&2
fi

cat <<EOF

Setup complete!

Updater logs:  $LOG_DIR/updater.log
Server logs:   docker logs -f lfc-tv
Manual update: ./scripts/linux/update-docker.sh
EOF
