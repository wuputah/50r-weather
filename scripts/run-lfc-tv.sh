#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_DIR"

# shellcheck source=./env.sh
. "$SCRIPT_DIR/env.sh"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: node (>= 22.12) not found in PATH ($PATH)" >&2
  exit 1
fi

if [ ! -d "$REPO_DIR/node_modules" ]; then
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "Error: pnpm not found and node_modules is missing" >&2
    exit 1
  fi
  pnpm install --frozen-lockfile
fi

if [ ! -f "$REPO_DIR/.output/server/index.mjs" ]; then
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "Error: pnpm not found and production bundle is missing" >&2
    exit 1
  fi
  pnpm build
fi

export NODE_ENV="${NODE_ENV:-production}"
export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-8780}"

exec node "$REPO_DIR/.output/server/index.mjs"
