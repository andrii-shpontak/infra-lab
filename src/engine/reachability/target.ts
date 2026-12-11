import { isHostname } from '../net/hostname';
import { parseIpv4 } from '../net/ipv4';
import type { ParsedTarget, TargetScheme } from './types';

const DEFAULT_PORTS: Record<TargetScheme, number | null> = {
  http: 80,
  https: 443,
  ssh: 22,
  tcp: null,
  postgres: 5432,
  mysql: 3306,
  redis: 6379,
  mongodb: 27017,
};

const SCHEMES: readonly TargetScheme[] = [
  'http',
  'https',
  'ssh',
  'tcp',
  'postgres',
  'mysql',
  'redis',
  'mongodb',
];

const SUPPORTED = 'http, https, ssh, tcp, postgres, mysql, redis, mongodb';

const SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i;
const SSH_COMMAND = /^ssh\s+(\S+)$/i;
const PORT_PATTERN = /^\d+$/;

function toScheme(name: string): TargetScheme | null {
  const lower = name.toLowerCase();
  if (lower === 'postgresql') return 'postgres';
  return SCHEMES.find((scheme) => scheme === lower) ?? null;
}

export function parseTarget(text: string): ParsedTarget | string {
  const input = text.trim();
  if (input === '') {
    return 'Enter where the request goes, e.g. https://api.example.com or postgres:5432.';
  }

  let scheme: TargetScheme | null = null;
  let rest = input;
  let explicit = true;
  const command = SSH_COMMAND.exec(input);
  const prefixed = SCHEME_PATTERN.exec(input);
  if (command?.[1] !== undefined) {
    scheme = 'ssh';
    rest = command[1];
  } else if (prefixed?.[1] !== undefined && prefixed[2] !== undefined) {
    scheme = toScheme(prefixed[1]);
    if (scheme === null) {
      return `Unknown scheme "${prefixed[1].toLowerCase()}". Supported: ${SUPPORTED}.`;
    }
    rest = prefixed[2];
  } else {
    explicit = false;
  }

  const afterHash = rest.split('#')[0] ?? '';
  const [beforeQuery = ''] = afterHash.split('?');
  const slash = beforeQuery.indexOf('/');
  const authority = slash === -1 ? beforeQuery : beforeQuery.slice(0, slash);
  const path = slash === -1 ? '/' : beforeQuery.slice(slash);
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
  const colon = hostPort.lastIndexOf(':');
  const host = (colon === -1 ? hostPort : hostPort.slice(0, colon)).toLowerCase();
  const portText = colon === -1 ? null : hostPort.slice(colon + 1);

  if (!explicit) scheme = portText === null ? 'http' : 'tcp';
  if (scheme === null) return `Unknown scheme. Supported: ${SUPPORTED}.`;

  if (host !== 'localhost' && parseIpv4(host) === null && !isHostname(host)) {
    return `"${host}" isn't a valid host name or IPv4 address.`;
  }

  let port = DEFAULT_PORTS[scheme];
  if (portText !== null) {
    port = PORT_PATTERN.test(portText) ? Number(portText) : 0;
    if (port < 1 || port > 65535) return `"${portText}" isn't a valid port (1-65535).`;
  }
  if (port === null) return 'tcp:// needs a port, e.g. tcp://db-1:5432.';

  const showPort = port !== DEFAULT_PORTS[scheme];
  const display = `${scheme}://${host}${showPort ? `:${String(port)}` : ''}${path === '/' ? '' : path}`;
  return { scheme, host, port, path, display };
}
