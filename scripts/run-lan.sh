#!/usr/bin/env bash
set -euo pipefail

install_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
node_bin=${SOUNDTUBE_NODE_BIN:-$(command -v node)}
npm_bin=${SOUNDTUBE_NPM_BIN:-$(command -v npm)}
active_file="$install_root/.local-updates/active"
previous_file="$install_root/.local-updates/previous"

if [[ ! -x $node_bin ]]; then
  printf '%s\n' 'Node.js was not found. Reinstall the SoundTube service or fix SOUNDTUBE_NODE_BIN.' >&2
  exit 1
fi

cd "$install_root"
just_updated=0
while :; do
  active='.'
  if [[ -f $active_file ]]; then
    IFS= read -r active < "$active_file" || true
  fi
  if [[ $active != '.' && ! $active =~ ^\.local-updates/releases/v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    printf '%s\n' 'SoundTube update pointer is invalid.' >&2
    exit 1
  fi
  release_dir="$install_root/$active"
  if [[ ! -f $release_dir/dist-server/index.js || ! -f $release_dir/dist/index.html ]]; then
    printf '%s\n' "SoundTube build is missing in $release_dir." >&2
    exit 1
  fi

  started_at=$(date +%s)
  set +e
  HOST=0.0.0.0 PORT=5173 APP_SERVE_STATIC=1 SOUNDTUBE_UPDATER_LAUNCHER=1 \
    SOUNDTUBE_INSTALL_ROOT="$install_root" SOUNDTUBE_NPM_BIN="$npm_bin" APP_STATIC_DIR="$release_dir/dist" \
    "$node_bin" "$release_dir/dist-server/index.js"
  exit_code=$?
  set -e
  if (( exit_code == 75 )); then
    just_updated=1
    continue
  fi

  # A newly installed release that fails immediately falls back to the
  # previous build. The original install and its local data stay in place.
  if (( just_updated == 1 && exit_code != 0 && $(date +%s) - started_at < 30 )) && [[ $active != '.' && -f $previous_file ]]; then
    IFS= read -r previous < "$previous_file" || true
    if [[ $previous == '.' || $previous =~ ^\.local-updates/releases/v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      printf '%s\n' "New release failed to start. Rolling back to $previous." >&2
      printf '%s\n' "$previous" > "$active_file"
      printf '%s\n' 'failed' > "$install_root/.local-updates/rollback"
      just_updated=0
      continue
    fi
  fi
  exit "$exit_code"
done
