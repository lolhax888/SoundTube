#!/usr/bin/env bash
set -euo pipefail

if (( EUID == 0 )); then
  printf '%s\n' 'Run this as your normal desktop user, without sudo.' >&2
  exit 1
fi

name=${1:-soundtube}
if [[ ! $name =~ ^[a-z][a-z0-9-]{0,62}$ || $name == *- ]]; then
  printf '%s\n' 'Use a lowercase name starting with a letter, followed by letters, numbers, or hyphens.' >&2
  exit 1
fi
if ! command -v sudo >/dev/null || ! command -v systemctl >/dev/null || ! command -v awk >/dev/null; then
  printf '%s\n' 'This script needs sudo, systemd, and awk. See docs/INSTALL-LINUX.md.' >&2
  exit 1
fi

config=/etc/avahi/avahi-daemon.conf
if [[ ! -f $config ]] || ! systemctl list-unit-files avahi-daemon.service --no-legend 2>/dev/null | grep -q avahi-daemon.service; then
  printf '%s\n' 'Install Avahi first using the command for your distribution in docs/INSTALL-LINUX.md.' >&2
  exit 1
fi
if ! grep -Eq '^\[server\][[:space:]]*$' "$config"; then
  printf '%s\n' "Could not find [server] in $config; no changes made." >&2
  exit 1
fi

temporary=$(mktemp)
trap 'rm -f -- "$temporary"' EXIT
awk -v name="$name" '
  /^\[server\][[:space:]]*$/ {
    in_server = 1
    print
    print "host-name=" name
    print "host-name-from-machine-id=no"
    print "domain-name=local"
    next
  }
  /^\[[^]]+\][[:space:]]*$/ { in_server = 0 }
  in_server && /^[[:space:]]*(host-name|host-name-from-machine-id|domain-name)[[:space:]]*=/ { next }
  { print }
' "$config" > "$temporary"

backup="$config.soundtube.bak"
if ! sudo test -e "$backup" && ! sudo test -L "$backup"; then
  sudo cp -- "$config" "$backup"
fi
sudo install -m 0644 -- "$temporary" "$config"
sudo systemctl enable --now avahi-daemon.service
sudo systemctl restart avahi-daemon.service

printf 'Avahi is configured to advertise %s.local.\n' "$name"
printf 'Guest URL: http://%s.local:5173/\n' "$name"
printf 'Original Avahi configuration: %s.soundtube.bak\n' "$config"
if command -v avahi-resolve-host-name >/dev/null; then
  if ! avahi-resolve-host-name "$name.local"; then
    printf '%s\n' 'The name did not resolve on this PC yet. Check Avahi status and try from a guest device.' >&2
  fi
fi
