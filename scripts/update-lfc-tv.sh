#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_DIR"

# shellcheck source=./env.sh
. "$SCRIPT_DIR/env.sh"

UPSTREAM_URL="${LFC_TV_GIT_URL:-https://github.com/wuputah/50r-weather.git}"
SERVICE_LABEL="${LFC_TV_SERVICE_LABEL:-com.lockhartflyingclub.lfc-tv}"
LOCK_DIR="/tmp/lfc-tv-update.lock"
FORCE_RESTART=0

case "${1:-}" in
  "") ;;
  --restart) FORCE_RESTART=1 ;;
  *)
    echo "Usage: $0 [--restart]" >&2
    exit 1
    ;;
esac

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

cleanup_lock() {
  rm -rf "$LOCK_DIR" >/dev/null 2>&1 || true
}

acquire_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_DIR/pid"
    trap cleanup_lock EXIT
    return 0
  fi

  if [ -f "$LOCK_DIR/pid" ]; then
    old_pid="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
    if [ -n "$old_pid" ] && ! kill -0 "$old_pid" 2>/dev/null; then
      rm -rf "$LOCK_DIR"
      if mkdir "$LOCK_DIR" 2>/dev/null; then
        printf '%s\n' "$$" > "$LOCK_DIR/pid"
        trap cleanup_lock EXIT
        return 0
      fi
    fi
  fi

  log "Another update check is already running; skipping."
  exit 0
}

restart_service() {
  local uid_num
  uid_num="$(id -u)"

  if launchctl print "gui/$uid_num/$SERVICE_LABEL" >/dev/null 2>&1; then
    log "Restarting launchd service gui/$uid_num/$SERVICE_LABEL"
    launchctl kickstart -k "gui/$uid_num/$SERVICE_LABEL"
    return 0
  fi

  if launchctl list "$SERVICE_LABEL" >/dev/null 2>&1; then
    log "Restarting launchd service $SERVICE_LABEL"
    launchctl stop "$SERVICE_LABEL" || true
    launchctl start "$SERVICE_LABEL"
    return 0
  fi

  log "Warning: launchd service $SERVICE_LABEL is not loaded; updated build is ready on disk."
}

acquire_lock

export GIT_TERMINAL_PROMPT=0

if [ ! -d "$REPO_DIR/.git" ]; then
  echo "Error: $REPO_DIR is not a git checkout." >&2
  exit 1
fi

for cmd in git node pnpm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: required command '$cmd' not found in PATH ($PATH)" >&2
    exit 1
  fi
done

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" = "HEAD" ] || [ -z "$BRANCH" ]; then
  echo "Error: detached HEAD in $REPO_DIR; check out a branch (e.g. main) before enabling auto-updates." >&2
  exit 1
fi

OLD_HEAD="$(git rev-parse HEAD)"
log "Checking $UPSTREAM_URL ($BRANCH) from $OLD_HEAD"
git fetch --tags "$UPSTREAM_URL" "$BRANCH"

NEW_HEAD="$(git rev-parse FETCH_HEAD)"
if [ "$OLD_HEAD" = "$NEW_HEAD" ]; then
  log "Already up to date."
  if [ "$FORCE_RESTART" -eq 1 ]; then
    restart_service
  fi
  exit 0
fi

log "Update found ($OLD_HEAD -> $NEW_HEAD); pulling changes..."
if ! git merge --ff-only FETCH_HEAD; then
  echo "Error: fast-forward pull failed (local commits or dirty working tree in $REPO_DIR)." >&2
  exit 1
fi

if [ ! -d "$REPO_DIR/node_modules" ] || ! git diff --quiet "$OLD_HEAD" "$NEW_HEAD" -- package.json pnpm-lock.yaml; then
  log "Dependencies changed; running pnpm install --frozen-lockfile..."
  pnpm install --frozen-lockfile
fi

log "Building production bundle..."
pnpm build

restart_service
log "Update complete ($NEW_HEAD)."
