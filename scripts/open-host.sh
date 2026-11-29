#!/bin/sh
set -eu

if ! command -v curl >/dev/null 2>&1 || ! command -v xdg-open >/dev/null 2>&1; then
  printf '%s\n' 'Opening the host browser needs curl and xdg-open (xdg-utils).' >&2
  exit 1
fi

# A desktop login can finish before the system service is ready.
attempt=0
while [ "$attempt" -lt 60 ]; do
  if curl -fsS --max-time 2 http://127.0.0.1:5173/api/health >/dev/null 2>&1; then
    exec xdg-open http://127.0.0.1:5173/
  fi
  attempt=$((attempt + 1))
  sleep 1
done

printf '%s\n' 'SoundTube did not become available on port 5173 within one minute.' >&2
exit 1
