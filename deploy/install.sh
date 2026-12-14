#!/bin/sh
# Linux + Docker Compose v2. No changes to the live web server or DNS.
set -eu
cd "$(dirname "$0")"
umask 077
site=${1:-}
port=${2:-8787}
if ! printf '%s\n' "$site" | grep -Eq '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9_-]+)*/?$'; then
  echo 'Usage: sh deploy/install.sh https://your.host[/music/] [8787]' >&2
  exit 2
fi
case "$port" in ''|*[!0-9]*|0*) echo 'Invalid port' >&2; exit 2;; esac
[ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || exit 2
authority=$(printf '%s' "$site" | cut -d/ -f3)
prefix=${site#"https://$authority"}
prefix=${prefix%/}/
host=$(printf '%s' "${authority%%:*}" | tr 'A-Z' 'a-z')
origin=https://$host
case "$authority" in
  *:*)
    public_port=$(printf '%s' "${authority##*:}" | sed 's/^0*//')
    if [ -z "$public_port" ] || [ "$public_port" -gt 65535 ]; then
      echo 'Invalid HTTPS port' >&2
      exit 2
    fi
    if [ "$public_port" != 443 ]; then origin=$origin:$public_port; fi
    ;;
esac
export SMF_ORIGIN="$origin" SMF_PORT="$port"
nginx_block() {
  cat <<BLOCK
# Application origin: $origin
# In the existing HTTPS server, replace only the application's location.
location ^~ $prefix {
    client_max_body_size 4k;
    proxy_pass http://127.0.0.1:$port/;
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_cache off;
    proxy_connect_timeout 5s;
    proxy_read_timeout 20s;
}
BLOCK
}
docker compose -f compose.yaml config --quiet
if [ "${SMF_CHECK_ONLY:-0}" = 1 ]; then nginx_block; exit 0; fi
docker compose -f compose.yaml up --build --detach --wait --wait-timeout 90
printf 'SMF_ORIGIN=%s\nSMF_PORT=%s\n' "$origin" "$port" > .env
nginx_block > site.inc
cat site.inc
printf '\nReady on 127.0.0.1:%s. After proxy setup run: sh deploy/check.sh %s%s\n' "$port" "$origin" "$prefix"
