#!/usr/bin/env bash
# Open the game full screen for an event. Needs a browser, nothing else: no
# network, no server, no Node. Press Alt+F4 to leave.
#
#   ./play.sh            full-screen kiosk
#   ./play.sh window     an ordinary window
set -euo pipefail
cd "$(dirname "$0")"
game="file://$PWD/matsya-dive.html"
[ -f matsya-dive.html ] || { echo "matsya-dive.html is missing. Build it with: npm ci && npm run build"; exit 1; }

browser=""
for b in google-chrome google-chrome-stable chromium chromium-browser; do
  command -v "$b" >/dev/null && { browser=$b; break; }
done
if [ -z "$browser" ]; then
  echo "Chrome or Chromium not found; opening the default browser. Press F11 for full screen."
  exec xdg-open "$game"
fi

# On a hybrid laptop the browser picks the integrated GPU unless told otherwise,
# and the offload variables only reach it through X11: a native Wayland window
# ignores them and quietly runs on the integrated GPU.
gpu=()
if command -v nvidia-smi >/dev/null && nvidia-smi -L >/dev/null 2>&1; then
  export __NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia
  [ -n "${DISPLAY:-}" ] && gpu=(--ozone-platform=x11)
fi

# A separate profile keeps the leaderboard between launches and stays out of
# the way of whatever browser windows are already open.
profile="${XDG_DATA_HOME:-$HOME/.local/share}/matsya-dive"
mode=(--kiosk "$game")
[ "${1:-}" = window ] && mode=(--start-maximized "--app=$game")
exec "$browser" "${mode[@]}" ${gpu[@]+"${gpu[@]}"} --user-data-dir="$profile" --no-first-run --no-default-browser-check \
  --disable-session-crashed-bubble --autoplay-policy=no-user-gesture-required --ignore-gpu-blocklist
