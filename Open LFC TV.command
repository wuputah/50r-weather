#!/bin/bash
set -u

URL="${LFC_TV_URL:-https://weather.lockhartflyingclub.org/}"
RELOAD_SEC="${LFC_TV_RELOAD_INTERVAL_SEC:-3600}"

if ! [ -d "/Applications/Google Chrome.app" ]; then
  printf 'Google Chrome not found at /Applications/Google Chrome.app\n' >&2
  read -r -p "Press Return to close..."
  exit 1
fi

printf 'Opening LFC TV in Chrome app mode: %s\n' "$URL"
open -na "Google Chrome" --args --app="$URL" --start-fullscreen

if ! [[ "$RELOAD_SEC" =~ ^[0-9]+$ ]] || [ "$RELOAD_SEC" -le 0 ]; then
  exit 0
fi

printf 'External auto-reload active every %ss (Ctrl+C to stop)...\n' "$RELOAD_SEC"

while sleep "$RELOAD_SEC"; do
  if ! pgrep -xq "Google Chrome"; then
    printf '[%s] Google Chrome closed; exiting.\n' "$(date '+%H:%M:%S')"
    exit 0
  fi

  HOUR=$((10#$(date '+%H')))
  if [ "$HOUR" -ge 22 ] || [ "$HOUR" -lt 7 ]; then
    printf '[%s] Quiet hours (22:00-07:00) — skipping reload.\n' "$(date '+%H:%M:%S')"
    continue
  fi

  osascript - "$URL" <<'APPLESCRIPT' >/dev/null 2>&1 || true
on run argv
  set targetPrefix to item 1 of argv
  tell application "Google Chrome"
    repeat with w in windows
      repeat with t in tabs of w
        if (URL of t) starts with targetPrefix then
          reload t
        end if
      end repeat
    end repeat
  end tell
end run
APPLESCRIPT
  printf '[%s] Reloaded %s\n' "$(date '+%H:%M:%S')" "$URL"
done
