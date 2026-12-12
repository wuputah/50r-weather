#!/bin/bash
# Shared runtime environment bootstrap for LFC TV launchd/cron scripts.

if [ -z "${REPO_DIR:-}" ]; then
  REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fi

export PATH="/opt/homebrew/opt/node@24/bin:/usr/local/opt/node@24/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"

if ! command -v node >/dev/null 2>&1 || ! command -v pnpm >/dev/null 2>&1; then
  if command -v mise >/dev/null 2>&1; then
    eval "$(mise env -s bash 2>/dev/null)" || true
  fi
fi

if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck source=/dev/null
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi

set -a
[ -f "$REPO_DIR/.env" ] && . "$REPO_DIR/.env"
[ -f "$REPO_DIR/.env.local" ] && . "$REPO_DIR/.env.local"
set +a
