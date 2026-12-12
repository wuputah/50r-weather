#!/bin/bash
set -u

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$REPO_DIR" || exit 1

# shellcheck source=./scripts/env.sh
. "$REPO_DIR/scripts/env.sh"

APP_URL="http://${HOST:-127.0.0.1}:${PORT:-8780}/"

if "$REPO_DIR/scripts/update-lfc-tv.sh" --restart; then
  for _ in {1..15}; do
    if curl -fsS "${APP_URL}api/version" >/dev/null 2>&1; then
      printf '\nLFC TV is up at %s\n' "$APP_URL"
      break
    fi
    sleep 1
  done
else
  printf '\nUpdate failed. Review the error above.\n' >&2
fi

read -r -p "Press Return to close..."
