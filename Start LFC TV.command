#!/bin/bash
cd "$(dirname "$0")" || exit 1

export PATH="$HOME/.local/share/mise/shims:/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v node >/dev/null 2>&1 || ! command -v pnpm >/dev/null 2>&1; then
  if command -v mise >/dev/null 2>&1; then
    eval "$(mise env -s bash 2>/dev/null)" || true
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo 'Install Node.js (>=22.12) from https://nodejs.org/ then try again.'
  open https://nodejs.org/
  read -r
  exit 1
fi

# Stop older LFC TV Python servers owned by this user.
for port in 8765 8766 8767 8768 8769 8770 8771; do
  for oldpid in $(lsof -nP -tiTCP:$port -sTCP:LISTEN 2>/dev/null); do
    cmd=$(ps -p "$oldpid" -o command= 2>/dev/null)
    cwd=$(lsof -a -p "$oldpid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
    case "$cmd" in *python*server.py*|*Python*server.py*)
      case "$cwd" in */LFC-TV*) kill "$oldpid" 2>/dev/null || true;; esac;;
    esac
  done
done

if curl -fsS http://127.0.0.1:8780/api/version | grep -q '2\.0'; then
  open http://127.0.0.1:8780/
  exit 0
fi

if [ ! -d node_modules ]; then
  if ! command -v pnpm >/dev/null 2>&1; then
    echo 'Install pnpm (https://pnpm.io/installation) then try again.'
    read -r
    exit 1
  fi
  pnpm install || { read -r; exit 1; }
fi

if [ ! -f .output/server/index.mjs ] || [ -n "$(find src vite.config.ts package.json -newer .output/server/index.mjs 2>/dev/null)" ]; then
  pnpm build || { read -r; exit 1; }
fi

HOST=127.0.0.1 PORT=8780 node .output/server/index.mjs &
pid=$!
trap 'kill "$pid" 2>/dev/null' EXIT

for i in {1..20}; do
  if curl -fsS http://127.0.0.1:8780/api/weather >/dev/null 2>&1; then
    open http://127.0.0.1:8780/
    break
  fi
  sleep 1
done

echo 'LFC TV is running on http://127.0.0.1:8780/. Keep this window open. Press Control-C to stop.'
wait "$pid"
