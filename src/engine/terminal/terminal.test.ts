import { describe, expect, it } from 'vitest';
import { generateProject } from '../generators';
import { cidrContains } from '../net/ipv4';
import { CLOUDFLARE_IPV4_RANGES } from '../net/cloudflare';
import { trace } from '../reachability/trace';
import type { TraceRequest } from '../reachability/types';
import { allowIn, pub } from '../testing';
import { runCommand } from './run';
import { kubernetesLab, laptop, onHost, webLab } from './testProject';
import type { TerminalResult } from './types';

const run = (ctx: Parameters<typeof runCommand>[0], line: string): TerminalResult =>
  runCommand(ctx, line);

function failed(result: TerminalResult): { trace: TraceRequest | null } {
  if (result.failure === null) throw new Error(`expected a failure, got:\n${result.output}`);
  return result.failure;
}

const lines = (result: TerminalResult): string[] => result.output.split('\n');

function edgeOf(project: ReturnType<typeof webLab>['project']) {
  const edge = project.graph.nodes.find((node) => node.name === 'edge');
  if (edge?.kind !== 'proxy') throw new Error('edge expected');
  return edge;
}

describe('curl', () => {
  it('shows the steps of a request that works', () => {
    const { project, host } = webLab();
    const ip = host.publicIp ?? '';
    const result = run(laptop(project), 'curl -v https://app.example.com/');
    expect(result.failure).toBeNull();
    expect(lines(result)).toEqual(
      expect.arrayContaining([
        `*   Trying ${ip}:443...`,
        `* Connected to app.example.com (${ip}) port 443`,
        '> GET / HTTP/1.1',
        '> Host: app.example.com',
        '< HTTP/1.1 200 OK',
      ]),
    );
  });

  it('connection refused matches the trace and offers it in the trace panel', () => {
    const { project, host } = webLab();
    // ufw must let 443 in, otherwise it is ufw (silently) and not the missing listener that stops the request.
    allowIn(host, 443, '0.0.0.0/0', 'ufw');
    edgeOf(project).placement?.publish.splice(0, 2, pub(80));
    const result = run(laptop(project), 'curl -v https://app.example.com/');
    const request: TraceRequest = {
      source: { kind: 'laptop', ip: '192.0.2.10' },
      target: 'https://app.example.com/',
    };
    const traced = trace(project.graph, request);
    expect(traced.outcome).toMatchObject({ kind: 'blocked' });
    const symptom = traced.outcome.kind === 'blocked' ? traced.outcome.symptom : '';
    expect(symptom).toBe(
      'curl: (7) Failed to connect to app.example.com port 443: Connection refused',
    );
    expect(lines(result)).toContain(symptom);
    expect(lines(result)).toContain(
      `* connect to ${host.publicIp ?? ''} port 443 failed: Connection refused`,
    );
    expect(failed(result).trace).toEqual(request);
    expect(result.output).toMatch(/\n# why: .+/);
  });

  it('a silent drop is a timeout', () => {
    const { project } = webLab();
    const [web] = project.graph.hosts;
    if (web === undefined) throw new Error('host expected');
    web.cloudFirewall.inbound = web.cloudFirewall.inbound.filter((rule) => rule.ports.from !== 443);
    const result = run(laptop(project), 'curl https://app.example.com/');
    expect(lines(result)).toContain(
      'curl: (28) Failed to connect to app.example.com port 443: Connection timed out',
    );
    expect(result.output).toContain('# why: Cloud Firewall');
  });

  it("an unknown name fails to resolve, and -s hides curl's own message but not the why", () => {
    const { project } = webLab();
    const loud = run(laptop(project), 'curl -v https://nope.example.com');
    expect(lines(loud)).toEqual(
      expect.arrayContaining([
        '* Could not resolve host: nope.example.com',
        'curl: (6) Could not resolve host: nope.example.com',
      ]),
    );
    const quiet = run(laptop(project), 'curl -s https://nope.example.com');
    expect(quiet.output).not.toContain('curl: (6)');
    expect(quiet.output).toContain('# why:');
    expect(quiet.failure).not.toBeNull();
  });

  it('a proxy whose upstream is down answers 502 Bad Gateway', () => {
    const { project } = webLab();
    const route = edgeOf(project).routes[0];
    if (route === undefined) throw new Error('route expected');
    route.targetPort = 3999;
    const result = run(laptop(project), 'curl -I https://app.example.com/');
    expect(lines(result)).toContain('HTTP/1.1 502 Bad Gateway');
    expect(result.output).toContain('# why:');
    expect(failed(result).trace?.target).toBe('https://app.example.com/');
  });

  it('Always Use HTTPS is a 301 that -L follows', () => {
    const { project } = webLab();
    const plain = run(laptop(project), 'curl -I http://shop.dev');
    expect(plain.failure).toBeNull();
    expect(lines(plain)).toEqual(
      expect.arrayContaining(['HTTP/1.1 301 Moved Permanently', 'location: https://shop.dev/']),
    );
    const followed = run(laptop(project), 'curl -vL http://shop.dev');
    expect(followed.output).toContain("* Issue another request to this URL: 'https://shop.dev/'");
    expect(followed.output).toContain(':443...');
  });

  it('rejects unknown options, missing URLs and other protocols with an explanation', () => {
    const { project } = webLab();
    const ctx = laptop(project);
    for (const line of ['curl --frobnicate x', 'curl', 'curl postgres://db:5432']) {
      const result = run(ctx, line);
      expect(result.failure).not.toBeNull();
      expect(result.output).toContain('# why:');
    }
  });

  it('on a server, localhost reaches only published ports', () => {
    const { project, host } = webLab();
    const ctx = onHost(project, host);
    const open = run(ctx, 'curl -v http://localhost:443');
    expect(open.failure).toBeNull();
    expect(open.output).toContain('# answered by edge');
    const closed = run(ctx, 'curl http://localhost:3000');
    expect(closed.output).toContain('Connection refused');
    expect(closed.output).toContain('# why:');
  });

  it('a server reaches its own public name through the same trace as the laptop', () => {
    const { project, host } = webLab();
    const result = run(onHost(project, host), 'curl -v https://app.example.com/');
    expect(result.failure).toBeNull();
    expect(result.output).toContain('< HTTP/1.1 200 OK');
  });
});

describe('a shell on the server', () => {
  it('does not see Docker service names, unlike a container', () => {
    const { project, host } = webLab();
    const result = run(onHost(project, host), 'curl http://api:3000');
    expect(result.output).toContain('curl: (6) Could not resolve host: api');
    expect(result.output).toContain('Docker service name');
    const api = project.graph.nodes.find((node) => node.name === 'api');
    const fromContainer = trace(project.graph, {
      source: { kind: 'service', nodeId: api?.id ?? '' },
      target: 'http://postgres:5432',
    });
    expect(fromContainer.outcome.kind).toBe('reached');
  });

  it('is rejected by the trace when the server does not exist', () => {
    const { project } = webLab();
    const result = trace(project.graph, {
      source: { kind: 'host', hostId: 'missing' },
      target: 'http://x.example.com',
    });
    expect(result.outcome).toEqual({ kind: 'invalid', reason: "The source server doesn't exist." });
  });
});

describe('dig and nslookup', () => {
  it('a plain A record answers with the origin', () => {
    const { project, host } = webLab();
    const result = run(laptop(project), 'dig app.example.com');
    expect(result.failure).toBeNull();
    expect(result.output).toContain('status: NOERROR');
    expect(result.output).toContain(`app.example.com.\t300\tIN\tA\t${host.publicIp ?? ''}`);
  });

  it('follows a CNAME chain', () => {
    const { project, host } = webLab();
    const result = run(laptop(project), 'dig old.example.com +short');
    expect(lines(result)).toEqual(['www.example.com', 'app.example.com', host.publicIp ?? '']);
    const full = run(laptop(project), 'dig old.example.com');
    expect(full.output).toContain('old.example.com.\t300\tIN\tCNAME\twww.example.com.');
  });

  it('a proxied record hides the origin behind Cloudflare addresses', () => {
    const { project, host } = webLab();
    const result = run(laptop(project), 'dig shop.dev +short');
    const answers = lines(result);
    expect(answers).toHaveLength(2);
    for (const address of answers) {
      expect(CLOUDFLARE_IPV4_RANGES.some((range) => cidrContains(range, address))).toBe(true);
    }
    expect(result.output).not.toContain(host.publicIp ?? 'x');
  });

  it('NXDOMAIN explains itself and links the trace', () => {
    const { project } = webLab();
    const result = run(laptop(project), 'dig nope.example.com');
    expect(result.output).toContain('status: NXDOMAIN');
    expect(result.output).toContain("# why: nope.example.com doesn't resolve");
    expect(failed(result).trace?.target).toBe('http://nope.example.com');
    const short = run(laptop(project), 'dig nope.example.com +short');
    expect(short.output.startsWith('# why:')).toBe(true);
  });

  it('answers record types of the zone and nslookup prints the chain', () => {
    const { project } = webLab();
    const cname = run(laptop(project), 'dig www.example.com CNAME +short');
    expect(cname.output).toBe('app.example.com');
    const lookup = run(laptop(project), 'nslookup old.example.com');
    expect(lookup.output).toContain('old.example.com\tcanonical name = www.example.com.');
    expect(lookup.output).toContain('Name:\tapp.example.com');
    const missing = run(laptop(project), 'nslookup nope.example.com');
    expect(missing.output).toContain("** server can't find nope.example.com: NXDOMAIN");
    expect(missing.output).toContain('# why:');
  });
});

describe('ping and nc', () => {
  it('ping answers for an address that belongs to the project', () => {
    const { project, host } = webLab();
    const result = run(laptop(project), `ping -c 2 ${host.publicIp ?? ''}`);
    expect(result.failure).toBeNull();
    expect(result.output).toContain('2 packets transmitted, 2 received, 0% packet loss');
  });

  it('ping to a stray address is 100% loss with the model explained', () => {
    const { project } = webLab();
    const result = run(laptop(project), 'ping -c 1 198.51.100.77');
    expect(result.output).toContain('1 packets transmitted, 0 received, 100% packet loss');
    expect(result.output).toContain('ICMP is not governed by the firewall rules');
  });

  it('nc reports success and the same blocked hop as the trace', () => {
    const { project, host } = webLab();
    const ctx = laptop(project);
    expect(run(ctx, 'nc -zv app.example.com 443').output).toBe(
      'Connection to app.example.com 443 port [tcp/https] succeeded!',
    );
    const blocked = run(ctx, 'nc -zv app.example.com 5432');
    expect(blocked.output).toContain(
      'nc: connect to app.example.com port 5432 (tcp) failed: Connection timed out',
    );
    expect(failed(blocked).trace?.target).toBe('tcp://app.example.com:5432');
    expect(host.publicIp).not.toBeNull();
  });

  it('nc needs a host and a port', () => {
    const { project } = webLab();
    expect(run(laptop(project), 'nc -zv app.example.com').failure).not.toBeNull();
  });
});

describe('server commands', () => {
  it('ss -tlnp lists sshd and published ports but not unpublished containers', () => {
    const { project, host } = webLab();
    const result = run(onHost(project, host), 'ss -tlnp');
    const text = result.output;
    expect(text).toContain('0.0.0.0:22');
    expect(text).toContain('users:(("sshd"');
    expect(text).toMatch(/0\.0\.0\.0:443\s+0\.0\.0\.0:\*\s+users:\(\("docker-proxy"/);
    expect(text).not.toContain(':3000');
    expect(text).not.toContain(':5432');
  });

  it('a publication Docker would refuse does not listen', () => {
    const { project, host } = webLab();
    edgeOf(project).placement?.publish.push(pub(8443, 443, '10.9.9.9'));
    const text = run(onHost(project, host), 'ss -tlnp').output;
    expect(text).not.toContain('8443');
  });

  it('docker ps, network ls and compose ps read the placements', () => {
    const { project, host } = webLab();
    const api = project.graph.nodes.find((node) => node.name === 'api');
    if (api?.kind !== 'app') throw new Error('api expected');
    api.replicas = 2;
    const ctx = onHost(project, host);
    const ps = run(ctx, 'docker ps').output;
    for (const name of [
      'production-edge-1',
      'production-api-1',
      'production-api-2',
      'production-postgres-1',
    ]) {
      expect(ps).toContain(name);
    }
    expect(ps).toContain('0.0.0.0:443->443/tcp');
    expect(ps).toContain('caddy:2-alpine');
    expect(run(ctx, 'docker network ls').output).toMatch(/production_default\s+bridge\s+local/);
    const compose = run(ctx, 'docker compose ps').output;
    expect(compose).toMatch(/SERVICE/);
    expect(compose).toContain('production-api-2');
    expect(run(ctx, 'docker run x').failure).not.toBeNull();
  });

  it('ufw status verbose prints the rules and the Docker bypass', () => {
    const { project, host } = webLab();
    const ctx = onHost(project, host);
    const text = run(ctx, 'ufw status verbose').output;
    expect(text).toContain('Status: active');
    expect(text).toMatch(/22\/tcp\s+ALLOW IN\s+203\.0\.113\.9/);
    expect(text).toMatch(/80\/tcp\s+ALLOW IN\s+Anywhere/);
    expect(text).toContain('# note: Docker publishes 443');
    host.hostFirewall.enabled = false;
    expect(run(ctx, 'ufw status verbose').output).toContain('Status: inactive');
  });

  it('cat prints the generated Caddyfile and compose file', () => {
    const { project, host } = webLab();
    const ctx = onHost(project, host);
    const files = generateProject(project).files;
    const caddy = files.find((file) => file.path.endsWith('/Caddyfile'));
    const compose = files.find((file) => file.path.endsWith('/docker-compose.yml'));
    expect(run(ctx, 'cat /etc/caddy/Caddyfile').output).toBe(caddy?.content.replace(/\n$/, ''));
    expect(run(ctx, 'cat docker-compose.yml').output).toBe(compose?.content.replace(/\n$/, ''));
    const missing = run(ctx, 'cat /etc/nginx/nginx.conf');
    expect(missing.output).toContain('cat: /etc/nginx/nginx.conf: No such file or directory');
    expect(missing.output).toContain('docker-compose.yml');
  });

  it('ip addr shows the public address and the Docker bridges', () => {
    const { project, host } = webLab();
    const text = run(onHost(project, host), 'ip addr').output;
    expect(text).toContain(`inet ${host.publicIp ?? ''}/32 scope global eth0`);
    expect(text).toContain('docker0');
    expect(text).toContain('inet 172.18.0.1/16');
    expect(run(laptop(project), 'ip addr').output).toContain('inet 192.0.2.10/24');
  });

  it('server-only commands on the laptop say why they do not apply', () => {
    const { project } = webLab();
    for (const line of [
      'docker ps',
      'ss -tlnp',
      'ufw status verbose',
      'cat docker-compose.yml',
      'kubectl get pods',
    ]) {
      const result = run(laptop(project), line);
      expect(result.failure).not.toBeNull();
      expect(result.output).toContain('# why:');
    }
  });
});

describe('kubectl', () => {
  it('lists pods, services and ingresses of a namespace', () => {
    const { project, host } = kubernetesLab();
    const text = run(onHost(project, host), 'kubectl get pods,svc,ingress -n production').output;
    expect(text).toMatch(/pod\/api-\S+\s+1\/1\s+Running/);
    expect(text.match(/pod\/api-/g)).toHaveLength(2);
    expect(text).toContain('pod/postgres-0');
    expect(text).toMatch(/service\/postgres\s+ClusterIP\s+10\.96\.\d+\.\d+\s+<none>\s+5432\/TCP/);
    expect(text).toMatch(/ingress\.networking\.k8s\.io\/edge\s+nginx\s+api\.example\.com/);
  });

  it('a single type prints bare names, and the default namespace is empty', () => {
    const { project, host } = kubernetesLab();
    const ctx = onHost(project, host);
    expect(run(ctx, 'kubectl get svc -n production').output).toMatch(/^NAME\s+TYPE/);
    const empty = run(ctx, 'kubectl get pods');
    expect(empty.output).toContain('No resources found in default namespace.');
    expect(empty.output).toContain('# why: There is no namespace "default"');
  });

  it('describes network policies', () => {
    const { project, host } = kubernetesLab();
    const text = run(onHost(project, host), 'kubectl describe networkpolicy -n production').output;
    expect(text).toContain('Name:         default-deny-ingress');
    expect(text).toContain('Selected pods are isolated for ingress connectivity');
    expect(text).toContain('To Port: 5432/TCP');
    expect(text).toContain('PodSelector: app.kubernetes.io/name=api');
    expect(text).toContain('NamespaceSelector: kubernetes.io/metadata.name=ingress-nginx');
  });

  describe('cert-manager resources', () => {
    function certLab(certManager: boolean, dnsPointsHere: boolean, controller = true) {
      const { project, host } = kubernetesLab();
      const edge = edgeOf(project);
      edge.tls = 'auto';
      if (host.kubernetes === null) throw new Error('cluster expected');
      host.kubernetes.certManager = certManager;
      if (!controller) host.kubernetes.ingressController = null;
      if (dnsPointsHere) {
        project.graph.dnsZones.push({
          id: 'zone',
          domain: 'example.com',
          provider: 'route53',
          cloudflare: null,
          records: [
            {
              id: 'r',
              name: 'api',
              type: 'A',
              value: host.publicIp ?? '',
              ttl: 300,
              proxied: false,
            },
          ],
        });
      }
      return onHost(project, host);
    }

    it('says the API has no such type until cert-manager is installed', () => {
      const ctx = certLab(false, false);
      for (const command of [
        'kubectl get clusterissuer',
        'kubectl get certificates -n production',
        'kubectl get challenges -n production',
        'kubectl describe certificate edge-tls -n production',
      ]) {
        const result = run(ctx, command);
        expect(failed(result)).toBeDefined();
        expect(result.output).toMatch(/^error: the server doesn't have a resource type "\w+"/);
      }
    });

    it('lists the ClusterIssuer, and the Certificate as ready when validation passes', () => {
      const ctx = certLab(true, true);
      expect(run(ctx, 'kubectl get clusterissuer').output).toMatch(
        /^NAME\s+READY\s+AGE\nletsencrypt\s+True\s+2d$/,
      );
      expect(run(ctx, 'kubectl get certificate -n production').output).toMatch(
        /^NAME\s+READY\s+SECRET\s+AGE\nedge-tls\s+True\s+edge-tls\s+2d$/,
      );
      const described = run(ctx, 'kubectl describe certificate edge-tls -n production').output;
      expect(described).toContain('Kind:         Certificate');
      expect(described).toContain('Status:   True');
      expect(run(ctx, 'kubectl get challenges -n production').failure).not.toBeNull();
    });

    it('shows a False certificate, a pending challenge and the reason when DNS is missing', () => {
      const ctx = certLab(true, false);
      expect(run(ctx, 'kubectl get certs -n production').output).toMatch(
        /edge-tls\s+False\s+edge-tls/,
      );
      expect(run(ctx, 'kubectl get challenges -n production').output).toMatch(
        /^NAME\s+STATE\s+DOMAIN\s+AGE\nedge-tls-1-\w+-\w+\s+pending\s+api\.example\.com\s+2d$/,
      );
      const described = run(ctx, 'kubectl describe certificate -n production').output;
      expect(described).toContain('Status:   False');
      expect(described).toContain('Waiting for HTTP-01 challenge propagation');
      expect(described).toContain('no such host');
    });

    it('keeps the Certificate False when the cluster has no ingress controller', () => {
      const ctx = certLab(true, true, false);
      expect(run(ctx, 'kubectl get certs -n production').output).toMatch(
        /edge-tls\s+False\s+edge-tls/,
      );
      const described = run(ctx, 'kubectl describe certificate -n production').output;
      expect(described).toContain('Status:   False');
      expect(described).toContain('connection refused');
    });

    it('prefixes names when several types are listed and rejects an unknown certificate', () => {
      const ctx = certLab(true, true);
      expect(run(ctx, 'kubectl get certificate,ingress -n production').output).toContain(
        'certificate.cert-manager.io/edge-tls',
      );
      expect(run(ctx, 'kubectl describe certificate nope -n production').output).toContain(
        'certificates.cert-manager.io "nope" not found',
      );
    });
  });

  it('docker is not on a cluster and kubectl is not on a server', () => {
    const k8s = kubernetesLab();
    const docker = run(onHost(k8s.project, k8s.host), 'docker ps');
    expect(docker.output).toContain('bash: docker: command not found');
    expect(docker.output).toContain('kubectl get pods');
    const web = webLab();
    expect(run(onHost(web.project, web.host), 'kubectl get pods').failure).not.toBeNull();
  });
});

describe('shell behavior', () => {
  it('help lists the commands, clear clears, blank does nothing', () => {
    const { project } = webLab();
    const ctx = laptop(project);
    expect(run(ctx, 'help').output).toContain('curl');
    expect(run(ctx, 'clear').clear).toBe(true);
    expect(run(ctx, '   ')).toEqual({ output: '', failure: null, clear: false });
  });

  it('an unknown command is not found, with a hint', () => {
    const { project } = webLab();
    const result = run(laptop(project), 'systemctl status caddy');
    expect(result.output).toContain('bash: systemctl: command not found');
    expect(result.output).toContain('Type help');
    expect(result.failure).not.toBeNull();
  });

  it('pipes are refused with a reason', () => {
    const { project, host } = webLab();
    const result = run(onHost(project, host), 'docker ps | grep api');
    expect(result.failure).not.toBeNull();
    expect(result.output).toContain('# why:');
  });

  it('every failure ends with a why line', () => {
    const { project, host } = webLab();
    const lab = [laptop(project), onHost(project, host)];
    const bad = [
      'curl https://nope.example.com',
      'curl http://localhost:9',
      'dig nope.example.com',
      'nc -zv app.example.com 5432',
      'ping -c 1 198.51.100.77',
      'cat missing.txt',
      'docker nothing',
      'foo',
      'kubectl get pods',
    ];
    for (const ctx of lab) {
      for (const line of bad) {
        const result = run(ctx, line);
        if (result.failure !== null) {
          expect(lines(result).at(-1)).toMatch(/^# why: .+/);
        }
      }
    }
  });
});
