#!/bin/sh
# Exercise only the installer preflight. No container start or file writes.
set -eu
cd "$(dirname "$0")/.."
export SMF_CHECK_ONLY=1
check_site() {
  config=$(sh deploy/install.sh "$1")
  printf '%s\n' "$config" | grep -Fx "# Application origin: $2" >/dev/null
  printf '%s\n' "$config" | grep -Fx "location ^~ $3 {" >/dev/null
}
check_site https://Music.Example.org:443/Sheet/ https://music.example.org /Sheet/
check_site https://Music.Example.org:8443/music https://music.example.org:8443 /music/
check_site https://Music.Example.org/ https://music.example.org /
for port in 0 65536; do
  if sh deploy/install.sh "https://music.example.org:$port" 2>/dev/null; then exit 1; fi
done
echo 'OK: HTTPS origins, path case and ports'
