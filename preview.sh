#!/bin/sh
# Preview the site locally before pushing. Usage: ./preview.sh
# Serves this folder at http://localhost:8000 and opens it in your browser.
# Nothing here touches GitHub; press Ctrl+C to stop.
cd "$(dirname "$0")" || exit 1
PORT="${1:-8000}"
(sleep 1 && open "http://localhost:$PORT/") &
exec python3 -m http.server "$PORT" --bind 127.0.0.1
