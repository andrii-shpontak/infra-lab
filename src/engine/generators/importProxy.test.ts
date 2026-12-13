import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import type { InfraGraph, ProxyNode, ProxyRoute } from '../model/types';
import { app, graphOf, graphWithHosts, first, PRODUCTION_ID } from '../testing';
import { generateProject } from './generate';
import { importProxyConfig } from './importProxy';
import { poolProject, proxyProject } from './testProjects';
import type { ProxyImportEngine, ProxyImportResult } from './types';

function importText(
  graph: InfraGraph,
  text: string,
  engine: ProxyImportEngine,
  hostId: string | null = null,
): ProxyImportResult {
  const result = importProxyConfig(
    graph,
    text,
    { engine, hostId, environmentId: PRODUCTION_ID },
    createCounterRandom(),
  );
  if ('error' in result) throw new Error(result.error);
  return result;
}

function failure(text: string, engine: ProxyImportEngine): string {
  const graph = graphOf();
  const before = structuredClone(graph);
  const result = importProxyConfig(
    graph,
    text,
    { engine, hostId: null, environmentId: PRODUCTION_ID },
    createCounterRandom(),
  );
  if (!('error' in result)) throw new Error('an error was expected');
  expect(graph).toEqual(before);
  return result.error;
}

function proxyOf(result: ProxyImportResult): ProxyNode {
  const node = result.graph.nodes.find((candidate) => candidate.id === result.nodeIds[0]);
  if (node?.kind !== 'proxy') throw new Error('a proxy was expected');
  return node;
}

/** Routes as host | prefix | target name:port, so graphs with different ids compare equal. */
function shapes(graph: InfraGraph, routes: ProxyRoute[]): string[] {
  return routes
    .map((route) => {
      const target = graph.nodes.find((node) => node.id === route.targetId);
      return `${route.host}|${route.pathPrefix}|${target?.name ?? '?'}:${String(route.targetPort)}`;
    })
    .sort();
}

function generated(engine: 'caddy' | 'nginx', name: string, source = proxyProject(engine)) {
  const file = generateProject(source).files.find((candidate) =>
    candidate.path.endsWith(`/${name}`),
  );
  if (!file) throw new Error(`${name} expected`);
  const original = source.graph.nodes.find((node) => node.kind === 'proxy');
  if (original?.kind !== 'proxy') throw new Error('a proxy was expected');
  return { text: file.content, original, graph: source.graph };
}

describe('importProxyConfig: Caddyfile', () => {
  it('reads several addresses, http:// and the :80 form', () => {
    const result = importText(
      graphOf(app('api')),
      `a.example.com, b.example.com {
	reverse_proxy api:3000
}
http://plain.example.com {
	reverse_proxy http://api:3000
}
:80 {
	reverse_proxy api:3000
}`,
      'caddy',
    );
    const proxy = proxyOf(result);
    expect(shapes(result.graph, proxy.routes)).toEqual([
      'a.example.com|/|api:3000',
      'b.example.com|/|api:3000',
      'plain.example.com|/|api:3000',
      '|/|api:3000',
    ]);
    expect(proxy.tls).toBe('auto');
  });

  it('turns http:// only sites into tls off', () => {
    const result = importText(
      graphOf(app('api')),
      'http://x.com {\n\treverse_proxy api:3000\n}',
      'caddy',
    );
    expect(proxyOf(result).tls).toBe('off');
  });

  it('reads handle and handle_path prefixes and several upstreams as one pool', () => {
    const result = importText(
      graphOf(app('api'), app('web')),
      `example.com {
	handle /api/* {
		reverse_proxy api:3000 api-2:3000 {
			lb_policy least_conn
			health_uri /health
		}
	}
	handle_path /static/* {
		reverse_proxy web:80
	}
	handle {
		reverse_proxy web:80
	}
}`,
      'caddy',
    );
    const proxy = proxyOf(result);
    expect(shapes(result.graph, proxy.routes)).toEqual(
      [
        'example.com|/api|api-2:3000',
        'example.com|/api|api:3000',
        'example.com|/static|web:80',
        'example.com|/|web:80',
      ].sort(),
    );
    expect(proxy.loadBalancing).toEqual({ policy: 'least-connections', healthChecks: 'active' });
    expect(result.notes.some((entry) => entry.includes('handle_path'))).toBe(true);
    expect(result.notes.some((entry) => entry.includes('api-2'))).toBe(true);
  });

  it('maps tls internal and own certificates', () => {
    const internal = importText(
      graphOf(app('api')),
      'x.com {\n\ttls internal # comment\n\treverse_proxy api:3000\n}',
      'caddy',
    );
    expect(proxyOf(internal).tls).toBe('internal');
    const own = importText(
      graphOf(app('api')),
      'x.com {\n\ttls /etc/c.pem /etc/k.pem\n\treverse_proxy api:3000\n}',
      'caddy',
    );
    expect(proxyOf(own).tls).toBe('origin-ca');
    expect(own.notes.some((entry) => entry.includes('origin-ca'))).toBe(true);
  });

  it('skips the global block, snippets and imports with notes', () => {
    const result = importText(
      graphOf(app('api')),
      `{
	email me@example.com
}
(common) {
	encode gzip
}
x.com {
	import common
	reverse_proxy api:3000
}`,
      'caddy',
    );
    expect(result.notes.join('\n')).toMatch(/global options/);
    expect(result.notes.join('\n')).toMatch(/snippet \(common\)/);
    expect(result.notes.join('\n')).toMatch(/import common/);
    expect(proxyOf(result).routes).toHaveLength(1);
  });

  it('handles quoted strings and braces inside comments', () => {
    const result = importText(
      graphOf(app('api')),
      'x.com {\n\t# a } in a comment\n\theader X-A "a { b"\n\treverse_proxy api:3000\n}',
      'caddy',
    );
    expect(proxyOf(result).routes).toHaveLength(1);
    expect(result.notes.join('\n')).toMatch(/Skipped "header"/);
  });

  it('creates a stand-in app for an unknown upstream', () => {
    const result = importText(graphOf(), 'x.com {\n\treverse_proxy backend:8080\n}', 'caddy');
    const stub = result.graph.nodes.find((node) => node.name === 'backend');
    expect(stub?.kind).toBe('app');
    expect(stub?.kind === 'app' && stub.source).toEqual({ type: 'image', image: 'nginx:alpine' });
    expect(stub?.listen[0]?.port).toBe(8080);
    expect(result.notes.join('\n')).toMatch(/replace the image/);
    expect(result.nodeIds).toHaveLength(2);
  });

  it('explains the localhost trap', () => {
    const result = importText(graphOf(), 'x.com {\n\treverse_proxy localhost:3000\n}', 'caddy');
    expect(result.graph.nodes.some((node) => node.name === 'localhost-3000')).toBe(true);
    expect(result.notes.join('\n')).toMatch(/localhost is the proxy container itself/);
    const loopback = importText(graphOf(), 'x.com {\n\treverse_proxy 127.0.0.1:3000\n}', 'caddy');
    expect(loopback.notes.join('\n')).toMatch(/localhost is the proxy container itself/);
  });

  it('places the proxy and stand-ins on a host', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const host = first(hosts);
    const result = importText(graph, 'x.com {\n\treverse_proxy backend:8080\n}', 'caddy', host.id);
    expect(proxyOf(result).placement?.hostId).toBe(host.id);
    expect(proxyOf(result).placement?.publish.map((entry) => entry.hostPort)).toEqual([80, 443]);
    const stub = result.graph.nodes.find((node) => node.name === 'backend');
    expect(stub?.placement?.hostId).toBe(host.id);
  });

  it('reports syntax errors with a line number and leaves the graph alone', () => {
    expect(failure('x.com {\n\treverse_proxy api:3000\n', 'caddy')).toMatch(/line 1/);
    expect(failure('x.com {\n\treverse_proxy api:3000\n}\n}\n', 'caddy')).toMatch(/line 4/);
    expect(failure('x.com {\n\theader "oops\n}', 'caddy')).toMatch(/line 2/);
    expect(failure('x.com {\n\trespond ok\n}', 'caddy')).toMatch(/No routes found/);
  });
});

describe('importProxyConfig: nginx.conf', () => {
  it('reads server blocks, locations and proxy_pass', () => {
    const result = importText(
      graphOf(app('api'), app('web')),
      `http {
	server {
		listen 80;
		server_name example.com www.example.com;
		location /api { proxy_pass http://api:3000; }
		location / { proxy_pass http://web; }
	}
}`,
      'nginx',
    );
    expect(shapes(result.graph, proxyOf(result).routes)).toEqual(
      [
        'example.com|/api|api:3000',
        'example.com|/|web:80',
        'www.example.com|/api|api:3000',
        'www.example.com|/|web:80',
      ].sort(),
    );
    expect(proxyOf(result).tls).toBe('off');
  });

  it('turns an upstream block into a pool with its policy', () => {
    const result = importText(
      graphOf(),
      `upstream pool {
	ip_hash;
	server api:3000 max_fails=3;
	server api-2:3000;
}
server {
	listen 80;
	server_name example.com;
	location / { proxy_pass http://pool; }
}`,
      'nginx',
    );
    const proxy = proxyOf(result);
    expect(shapes(result.graph, proxy.routes)).toEqual([
      'example.com|/|api-2:3000',
      'example.com|/|api:3000',
    ]);
    expect(proxy.loadBalancing).toEqual({ policy: 'ip-hash', healthChecks: 'passive' });
  });

  it('maps ssl_certificate paths to TLS modes', () => {
    const conf = (certificate: string): string => `server {
	listen 443 ssl;
	server_name example.com;
	ssl_certificate ${certificate};
	ssl_certificate_key /k.pem;
	location / { proxy_pass http://api:3000; }
}`;
    const auto = importText(
      graphOf(app('api')),
      conf('/etc/letsencrypt/live/example.com/fullchain.pem'),
      'nginx',
    );
    expect(proxyOf(auto).tls).toBe('auto');
    const own = importText(graphOf(app('api')), conf('/etc/ssl/mine.pem'), 'nginx');
    expect(proxyOf(own).tls).toBe('origin-ca');
    expect(own.notes.join('\n')).toMatch(/\/etc\/ssl\/mine\.pem/);
  });

  it('notes include, regex locations and unknown directives', () => {
    const result = importText(
      graphOf(app('api')),
      `include /etc/nginx/mime.types;
events { worker_connections 1024; }
http {
	gzip on;
	server {
		listen 80;
		location ~ \\.php$ { proxy_pass http://api:3000; }
		location /x { return 301 /y; }
		location /ok { proxy_pass http://api:3000; }
	}
}`,
      'nginx',
    );
    const notes = result.notes.join('\n');
    expect(notes).toMatch(/include \/etc\/nginx\/mime\.types/);
    expect(notes).toMatch(/events block/);
    expect(notes).toMatch(/Skipped "gzip"/);
    expect(notes).toMatch(/only prefix locations/);
    expect(notes).toMatch(/no proxy_pass/);
    expect(shapes(result.graph, proxyOf(result).routes)).toEqual(['|/ok|api:3000']);
  });

  it('explains the localhost trap and creates a stand-in', () => {
    const result = importText(
      graphOf(),
      'server { listen 80; location / { proxy_pass http://127.0.0.1:3000; } }',
      'nginx',
    );
    expect(result.graph.nodes.some((node) => node.name === 'localhost-3000')).toBe(true);
    expect(result.notes.join('\n')).toMatch(/localhost is the proxy container itself/);
  });

  it('reports syntax errors with a line number and leaves the graph alone', () => {
    expect(failure('server {\n\tlisten 80\n}', 'nginx')).toMatch(/line 2/);
    expect(failure('server {\n\tlisten 80;\n', 'nginx')).toMatch(/line 1/);
    expect(failure('server { }\n}', 'nginx')).toMatch(/line 2/);
    expect(failure('server { listen 80; }', 'nginx')).toMatch(/No routes found/);
  });
});

describe('importProxyConfig: round trip', () => {
  it.each(['caddy', 'nginx'] as const)(
    'recovers the %s routes of the generated config',
    (engine) => {
      const { text, original, graph } = generated(
        engine,
        engine === 'caddy' ? 'Caddyfile' : 'nginx.conf',
      );
      const result = importText(graphOf(), text, engine);
      const imported = proxyOf(result);
      expect(shapes(result.graph, imported.routes)).toEqual(shapes(graph, original.routes));
      expect(imported.tls).toBe(original.tls);
    },
  );

  it.each([
    ['caddy', 'Caddyfile', { policy: 'least-connections', healthChecks: 'active' }],
    ['nginx', 'nginx.conf', { policy: 'ip-hash', healthChecks: 'passive' }],
  ] as const)('recovers the %s pool and its balancing', (engine, name, balancing) => {
    const { text, original, graph } = generated(engine, name, poolProject(engine, balancing));
    const result = importText(graphOf(), text, engine);
    const imported = proxyOf(result);
    expect(shapes(result.graph, imported.routes)).toEqual(shapes(graph, original.routes));
    expect(imported.loadBalancing.policy).toBe(balancing.policy);
    expect(imported.loadBalancing.healthChecks).toBe(balancing.healthChecks);
  });
});
