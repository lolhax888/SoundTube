#!/usr/bin/env bash
set -euo pipefail

if (( EUID == 0 )); then
  printf '%s\n' 'Run this as your normal desktop user, without sudo.' >&2
  exit 1
fi
if ! command -v sudo >/dev/null || ! command -v systemctl >/dev/null || ! command -v npm >/dev/null; then
  printf '%s\n' 'This script needs sudo, systemd, Node.js, and npm. See docs/INSTALL-LINUX.md.' >&2
  exit 1
fi

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
node_bin=$(command -v node || true)
npm_bin=$(command -v npm || true)
if [[ ! $node_bin = /* || ! $npm_bin = /* ]] || [[ ! -f $project_dir/package.json ]]; then
  printf '%s\n' 'Could not find Node.js or the SoundTube project directory.' >&2
  exit 1
fi
node_major=$("$node_bin" -p 'Number(process.versions.node.split(".")[0])')
if (( node_major < 20 )); then
  printf '%s\n' 'SoundTube needs Node.js 20 or newer.' >&2
  exit 1
fi

# Unit files have their own quoting and variable syntax. Accept spaces, but
# reject special path characters rather than generating an ambiguous unit.
for unsafe in '$' '%' '"' '\' $'\n' $'\r'; do
  if [[ $project_dir$node_bin$npm_bin == *"$unsafe"* ]]; then
    printf '%s\n' 'Move SoundTube to a path without $, %, quotes, backslashes, or line breaks, then retry.' >&2
    exit 1
  fi
done

if ! systemctl is-active --quiet soundtube.service 2>/dev/null; then
  if command -v ss >/dev/null && ss -H -ltn | awk '$4 ~ /:5173$/ { found = 1 } END { exit !found }'; then
    printf '%s\n' 'Port 5173 is already in use. Stop the running app before installing the service.' >&2
    exit 1
  fi
  if command -v curl >/dev/null \
    && curl -fsS --max-time 2 http://127.0.0.1:5173/api/health >/dev/null 2>&1; then
    printf '%s\n' 'A manually started SoundTube server is already using port 5173. Stop it, then retry.' >&2
    exit 1
  fi
fi

cd "$project_dir"
npm run build

unit_file=$(mktemp)
trap 'rm -f -- "$unit_file"' EXIT
cat > "$unit_file" <<EOF
[Unit]
Description=SoundTube local media server
After=network-online.target
Wants=network-online.target

[Service]
Type=exec
User=$(id -un)
WorkingDirectory="$project_dir"
Environment=HOST=0.0.0.0
Environment=PORT=5173
Environment=APP_SERVE_STATIC=1
Environment=SOUNDTUBE_NODE_BIN="$node_bin"
Environment=SOUNDTUBE_NPM_BIN="$npm_bin"
ExecStart="/bin/bash" "$project_dir/scripts/run-lan.sh"
Restart=on-failure
RestartSec=3
UMask=0077

[Install]
WantedBy=multi-user.target
EOF

sudo install -m 0644 -- "$unit_file" /etc/systemd/system/soundtube.service
sudo systemctl daemon-reload
sudo systemctl enable soundtube.service
sudo systemctl restart soundtube.service
sleep 1
if ! systemctl is-active --quiet soundtube.service; then
  printf '%s\n' 'The service did not stay active. Inspect: sudo journalctl -u soundtube.service -n 50 --no-pager' >&2
  exit 1
fi

printf '%s\n' 'SoundTube service installed and running on port 5173.'
printf '%s\n' 'Open http://127.0.0.1:5173/ in a browser on this PC for playback.'
printf '%s\n' 'Status: sudo systemctl status soundtube.service'
printf '%s\n' 'Logs: sudo journalctl -u soundtube.service -n 50 --no-pager'
