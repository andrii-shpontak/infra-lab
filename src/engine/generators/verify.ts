import type { Group } from './groups';
import { localChecks, type LocalCheck } from './readme';

const COMPOSE_FILES = '-f docker-compose.yml -f docker-compose.local.yml';

function checkLine(check: LocalCheck): string {
  return check.kind === 'tcp'
    ? `check_tcp ${check.port}`
    : `check_http ${check.insecure ? '-k ' : ''}'${check.url}'`;
}

/** The proxy config is validated by the image the compose file runs, mounted the way the local override mounts it. */
function validateLines(group: Group): string[] {
  const lines: string[] = [];
  for (const node of group.nodes) {
    if (node.kind !== 'proxy') continue;
    if (node.engine === 'caddy') {
      lines.push(
        `step "caddy validate (${node.name})" compose run --rm --no-deps -T ${node.name} caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`,
      );
    } else if (node.engine === 'nginx') {
      lines.push(
        `step "nginx -t (${node.name})" compose run --rm --no-deps -T ${node.name} nginx -t`,
      );
    } else if (node.engine === 'traefik') {
      lines.push(`echo "SKIP  ${node.name}: traefik has no offline config validator"`);
    }
  }
  return lines;
}

export function verifyScript(group: Group): string {
  const lines = [
    '#!/usr/bin/env bash',
    '# Validates the configs with the real tools, starts the stack on this machine,',
    '# runs the README checks against it and removes everything again.',
    'set -eu',
    'cd "$(dirname "$0")"',
    '',
    `compose() { docker compose ${COMPOSE_FILES} "$@"; }`,
    'failures=0',
    '',
    '# Nothing is running yet when the setup steps fail, so they stop the script.',
    'step() {',
    '  label=$1; shift',
    '  if output=$("$@" 2>&1); then echo "PASS  $label"; else echo "FAIL  $label"; echo "$output"; exit 1; fi',
    '}',
    '',
    'check_http() {',
    '  code=$(curl -s -o /dev/null -w \'%{http_code}\' --max-time 5 --retry 5 --retry-delay 1 --retry-connrefused "$@" || true)',
    '  case "$code" in',
    '    2*|3*) echo "PASS  $code  curl $*" ;;',
    '    *) echo "FAIL  $code  curl $*"; failures=$((failures + 1)) ;;',
    '  esac',
    '}',
    '',
    'check_tcp() {',
    '  if (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; then echo "PASS  tcp 127.0.0.1:$1"',
    '  else echo "FAIL  tcp 127.0.0.1:$1"; failures=$((failures + 1)); fi',
    '}',
    '',
    "trap 'compose down -v --remove-orphans >/dev/null 2>&1 || true' EXIT",
    '',
    'step "docker compose config" compose config -q',
    ...validateLines(group),
    'step "docker compose up" compose up -d --wait --wait-timeout 120',
    '',
    ...localChecks(group).map(checkLine),
    '',
    'if [ "$failures" -ne 0 ]; then echo "$failures check(s) failed"; exit 1; fi',
    'echo "All checks passed"',
    '',
  ];
  return lines.join('\n');
}
