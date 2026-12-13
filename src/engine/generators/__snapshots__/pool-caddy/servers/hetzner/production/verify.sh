#!/usr/bin/env bash
# Validates the configs with the real tools, starts the stack on this machine,
# runs the README checks against it and removes everything again.
set -eu
cd "$(dirname "$0")"

compose() { docker compose -f docker-compose.yml -f docker-compose.local.yml "$@"; }
failures=0

# Nothing is running yet when the setup steps fail, so they stop the script.
step() {
  label=$1; shift
  if output=$("$@" 2>&1); then echo "PASS  $label"; else echo "FAIL  $label"; echo "$output"; exit 1; fi
}

check_http() {
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 --retry 5 --retry-delay 1 --retry-connrefused "$@" || true)
  case "$code" in
    2*|3*) echo "PASS  $code  curl $*" ;;
    *) echo "FAIL  $code  curl $*"; failures=$((failures + 1)) ;;
  esac
}

check_tcp() {
  if (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; then echo "PASS  tcp 127.0.0.1:$1"
  else echo "FAIL  tcp 127.0.0.1:$1"; failures=$((failures + 1)); fi
}

trap 'compose down -v --remove-orphans >/dev/null 2>&1 || true' EXIT

step "docker compose config" compose config -q
step "caddy validate (edge)" compose run --rm --no-deps -T edge caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
step "docker compose up" compose up -d --wait --wait-timeout 120

check_http -k 'https://example.com.localhost:8443/'
check_http -k 'https://example.com.localhost:8443/'
check_http -k 'https://admin.example.com.localhost:8443/'

if [ "$failures" -ne 0 ]; then echo "$failures check(s) failed"; exit 1; fi
echo "All checks passed"
