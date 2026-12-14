#!/bin/sh
set -eu
base=${1%/}
case "$base" in https://*|http://127.0.0.1:*) ;; *) echo 'Expected https://site[/path/] or loopback' >&2; exit 2;; esac
get() {
  case "$base" in
    http://127.0.0.1:*) curl -fsS --max-time 20 -H 'X-Real-IP: 127.0.0.1' "$base/$1" ;;
    *) curl -fsS --max-time 20 "$base/$1" ;;
  esac
}
get '' | grep 'ranking.js?v=20261214v35' >/dev/null || { echo 'Stale index or missing front end'; exit 1; }
get 'scoring.js?v=20261214v35' | grep 'sight-35' >/dev/null || { echo 'Missing sight reading scorer'; exit 1; }
get 'ranking.js?v=20261214v35' | grep 'RankBoard' >/dev/null || exit 1
get 'api/rank/board?piece=08' | grep '"scheme":"sight-35"' >/dev/null || { echo 'Ranking route unavailable'; exit 1; }
echo 'OK: V3.5 page, scoring.js, ranking.js and composite board. No scores posted.'
