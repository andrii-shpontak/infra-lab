export type SymptomStyle = 'curl' | 'ssh' | 'nc' | 'node' | 'cloudflare';

export type SymptomKind =
  'dns' | 'timeout' | 'refused' | 'reset' | 'tls' | 'cert' | 'forbidden' | 'redirects' | 'tunnel';

export interface SymptomContext {
  /** As the user typed it. */
  host: string;
  /** Where the client actually connected; `node` prints it instead of the name. */
  ip: string;
  port: number;
}

export const BAD_GATEWAY = 'HTTP/1.1 502 Bad Gateway';
export const GATEWAY_TIMEOUT = 'HTTP/1.1 504 Gateway Time-out';
export const SERVICE_UNAVAILABLE = 'HTTP/1.1 503 Service Temporarily Unavailable';

type Template = (c: SymptomContext) => string;

const port = (c: SymptomContext): string => String(c.port);

type NetworkKind = Exclude<SymptomKind, 'forbidden' | 'redirects' | 'tunnel'>;

const TABLE: Record<Exclude<SymptomStyle, 'cloudflare'>, Record<NetworkKind, Template>> = {
  curl: {
    dns: (c) => `curl: (6) Could not resolve host: ${c.host}`,
    timeout: (c) =>
      `curl: (28) Failed to connect to ${c.host} port ${port(c)}: Connection timed out`,
    refused: (c) => `curl: (7) Failed to connect to ${c.host} port ${port(c)}: Connection refused`,
    reset: () => 'curl: (56) Recv failure: Connection reset by peer',
    tls: () => 'curl: (35) OpenSSL/3: error:0A00010B:SSL routines::wrong version number',
    cert: (c) =>
      `curl: (60) SSL: no alternative certificate subject name matches target host name '${c.host}'`,
  },
  ssh: {
    dns: (c) => `ssh: Could not resolve hostname ${c.host}: Name or service not known`,
    timeout: (c) => `ssh: connect to host ${c.host} port ${port(c)}: Connection timed out`,
    refused: (c) => `ssh: connect to host ${c.host} port ${port(c)}: Connection refused`,
    reset: () => 'kex_exchange_identification: read: Connection reset by peer',
    tls: () => 'ssh: unexpected TLS handshake on an SSH connection',
    cert: () => 'ssh: unexpected TLS certificate on an SSH connection',
  },
  nc: {
    dns: (c) => `nc: getaddrinfo for host "${c.host}" port ${port(c)}: Name or service not known`,
    timeout: (c) => `nc: connect to ${c.host} port ${port(c)} (tcp) failed: Connection timed out`,
    refused: (c) => `nc: connect to ${c.host} port ${port(c)} (tcp) failed: Connection refused`,
    reset: (c) => `Connection to ${c.host} port ${port(c)} succeeded, then reset by peer`,
    tls: () => 'nc: unexpected TLS handshake on a plain TCP connection',
    cert: () => 'nc: unexpected TLS certificate on a plain TCP connection',
  },
  node: {
    dns: (c) => `Error: getaddrinfo ENOTFOUND ${c.host}`,
    timeout: (c) => `Error: connect ETIMEDOUT ${c.ip}:${port(c)}`,
    refused: (c) => `Error: connect ECONNREFUSED ${c.ip}:${port(c)}`,
    reset: () => 'Error: read ECONNRESET',
    tls: () => 'Error: write EPROTO ... wrong version number',
    cert: (c) =>
      `Error: Hostname/IP does not match certificate's altnames: Host: ${c.host} (ERR_TLS_CERT_ALTNAME_INVALID)`,
  },
};

/** Failures that only an HTTP answer can describe, so every client style shows the same line. */
const HTTP_ANSWERS: Record<'forbidden' | 'redirects' | 'tunnel', string> = {
  forbidden: 'HTTP/1.1 403 Forbidden',
  redirects: 'ERR_TOO_MANY_REDIRECTS (curl -L: (47) Maximum (50) redirects followed)',
  tunnel: 'Error 1033: Argo Tunnel error',
};

const CLOUDFLARE: Partial<Record<SymptomKind, string>> = {
  forbidden: 'HTTP/1.1 403 Forbidden (Cloudflare block page, nothing reached your server)',
  cert: 'Error 526: Invalid SSL certificate',
  timeout: 'Error 522: Connection timed out',
  refused: 'Error 521: Web server is down',
  reset: 'Error 521: Web server is down',
  tls: 'Error 525: SSL handshake failed',
};

export function symptomText(
  style: SymptomStyle,
  kind: SymptomKind,
  context: SymptomContext,
): string {
  if (style === 'cloudflare' && CLOUDFLARE[kind] !== undefined) return CLOUDFLARE[kind];
  if (kind === 'forbidden' || kind === 'redirects' || kind === 'tunnel') return HTTP_ANSWERS[kind];
  return TABLE[style === 'cloudflare' ? 'curl' : style][kind](context);
}
