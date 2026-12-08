#!/bin/bash
cd "$(dirname "$0")" || exit 1
if ! command -v python3 >/dev/null || ! python3 --version >/dev/null 2>&1; then
 echo 'Install Python 3 from https://www.python.org/downloads/macos/ then try again.'; open https://www.python.org/downloads/macos/; read -r; exit 1
fi
# Stop only older LFC TV Python servers owned by this user.
for port in 8765 8766 8767 8768 8769 8770; do
  for oldpid in $(lsof -nP -tiTCP:$port -sTCP:LISTEN 2>/dev/null); do
    cmd=$(ps -p "$oldpid" -o command= 2>/dev/null)
    cwd=$(lsof -a -p "$oldpid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
    case "$cmd" in *python*server.py*|*Python*server.py*)
      case "$cwd" in */LFC-TV*) kill "$oldpid" 2>/dev/null || true;; esac;;
    esac
  done
done
if curl -fsS http://127.0.0.1:8771/api/version | grep -q '1\.1'; then open http://127.0.0.1:8771/index.html?v=11; exit 0; fi
python3 server.py &
pid=$!
trap 'kill "$pid" 2>/dev/null' EXIT
for i in {1..20}; do if curl -fsS http://127.0.0.1:8771/api/weather >/dev/null 2>&1; then open http://127.0.0.1:8771/index.html?v=11; break; fi; sleep 1; done
echo 'LFC TV is running. Keep this window open. Press Control-C to stop.'
wait "$pid"
