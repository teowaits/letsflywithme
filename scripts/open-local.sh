#!/usr/bin/env bash
# Serve the app from the repo root and open it in the default browser.
# Usage: ./scripts/open-local.sh [port]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${1:-5500}"
URL="http://127.0.0.1:${PORT}/"

cd "$ROOT"

if [[ ! -f assets/config.local.js ]]; then
  echo "Missing assets/config.local.js"
  echo "  cp assets/config.local.js.example assets/config.local.js"
  echo "  # then paste your referrer-restricted Maps key"
  exit 1
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port ${PORT} already in use — opening ${URL}"
else
  echo "Serving ${ROOT} on ${URL}"
  python3 -m http.server "$PORT" &
  SERVER_PID=$!
  trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT
  sleep 0.4
fi

if command -v open >/dev/null 2>&1; then
  open "$URL"
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL"
else
  echo "Open ${URL} in your browser"
fi

# If we started the server, keep it in the foreground
if [[ -n "${SERVER_PID:-}" ]]; then
  wait "$SERVER_PID"
fi
