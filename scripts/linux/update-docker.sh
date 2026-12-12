#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_DIR"

UPSTREAM_URL="${LFC_TV_GIT_URL:-https://github.com/wuputah/50r-weather.git}"
LOCK_DIR="/tmp/lfc-tv-docker-update.lock"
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

acquire_lock

export GIT_TERMINAL_PROMPT=0

if [ ! -d "$REPO_DIR/.git" ]; then
  echo "Error: $REPO_DIR is not a git checkout." >&2
  exit 1
fi

for cmd in git docker; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: required command '$cmd' not found in PATH ($PATH)" >&2
    exit 1
  fi
done

if ! docker info >/dev/null 2>&1; then
  echo "Error: Docker daemon is not running or current user lacks permission." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Error: 'docker compose' plugin not found." >&2
  exit 1
fi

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
    log "Recreating container (--restart)..."
    docker compose up -d --force-recreate
  fi
  exit 0
fi

log "Update found ($OLD_HEAD -> $NEW_HEAD); pulling changes..."
if ! git merge --ff-only FETCH_HEAD; then
  echo "Error: fast-forward pull failed (local commits or dirty working tree in $REPO_DIR)." >&2
  exit 1
fi

log "Rebuilding and updating Docker container..."
docker compose up -d --build
docker image prune -f >/dev/null 2>&1 || true

log "Update complete ($NEW_HEAD)."
