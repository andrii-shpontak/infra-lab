import { describe, expect, it } from 'vitest';
import type { InfraNode, ProxyNode } from '../model/types';
import { variable } from '../testing';
import { runCommand } from './run';
import { kubernetesLab, onHost, webLab } from './testProject';

type Lab = ReturnType<typeof webLab>;

function nodeOf(lab: Lab, name: string): InfraNode {
  const node = lab.project.graph.nodes.find((candidate) => candidate.name === name);
  if (node === undefined) throw new Error(`${name} expected`);
  return node;
}

function edgeOf(lab: Lab): ProxyNode {
  const edge = nodeOf(lab, 'edge');
  if (edge.kind !== 'proxy') throw new Error('proxy expected');
  return edge;
}

const loopbackApi = (lab: Lab): void => {
  const api = nodeOf(lab, 'api');
  api.listen = api.listen.map((listen) => ({ ...listen, address: '127.0.0.1' }));
};

const logs = (lab: Lab, name: string): string =>
  runCommand(onHost(lab.project, lab.host), `docker logs ${name}`).output;

describe('docker logs', () => {
  it('caddy: start-up, certificate and a refused upstream when api listens on 127.0.0.1', () => {
    const lab = webLab();
    loopbackApi(lab);
    const lines = logs(lab, 'edge').split('\n');
    expect(lines[0]).toContain('"msg":"using config from file"');
    expect(lines.some((line) => line.includes('"msg":"serving initial configuration"'))).toBe(true);
    expect(lines.some((line) => line.includes('"msg":"certificate obtained successfully"'))).toBe(
      true,
    );
    const error = lines.find((line) => line.includes('"logger":"http.log.error"'));
    expect(error).toBeDefined();
    expect(error).toMatch(/"level":"error"/);
    expect(error).toMatch(/"msg":"dial tcp 172\.18\.0\.\d+:3000: connect: connection refused"/);
    expect(error).toMatch(/"status":502/);
  });

  it('caddy: a healthy upstream leaves no error', () => {
    expect(logs(webLab(), 'edge')).not.toContain('"level":"error"');
  });

  it("caddy: reports the real Let's Encrypt error when validation cannot reach the proxy", () => {
    const lab = webLab();
    const zone = lab.project.graph.dnsZones.find((candidate) => candidate.id === 'zone-plain');
    const record = zone?.records.find((candidate) => candidate.name === 'app');
    if (record === undefined) throw new Error('record expected');
    record.value = '198.51.100.7';
    const line = logs(lab, 'edge')
      .split('\n')
      .find((candidate) => candidate.includes('could not get certificate from issuer'));
    expect(line).toContain('"level":"error"');
    expect(line).toMatch(/"error":"HTTP 400 urn:ietf:params:acme:error:connection - /);
  });

  it('app: shows the localhost trap and an ENOTFOUND for a name that does not exist', () => {
    const lab = webLab();
    loopbackApi(lab);
    const api = nodeOf(lab, 'api');
    api.variables.push(variable('CACHE_URL', 'redis://missing:6379'));
    const text = logs(lab, 'api');
    expect(text).toContain('listening on 127.0.0.1:3000');
    expect(text).toContain('Error: getaddrinfo ENOTFOUND missing');
  });

  it('app: api reaching postgres through the reference logs nothing wrong', () => {
    expect(logs(webLab(), 'api')).toBe('listening on 0.0.0.0:3000');
  });

  it('app: a refused database shows ECONNREFUSED', () => {
    const lab = webLab();
    const postgres = nodeOf(lab, 'postgres');
    postgres.listen = postgres.listen.map((listen) => ({ ...listen, address: '127.0.0.1' }));
    expect(logs(lab, 'api')).toMatch(/Error: connect ECONNREFUSED 172\.18\.0\.\d+:5432/);
  });

  it('nginx: refused upstream in the real error-log format', () => {
    const lab = webLab();
    loopbackApi(lab);
    edgeOf(lab).engine = 'nginx';
    const text = logs(lab, 'edge');
    expect(text).toContain('[notice] 1#1: start worker processes');
    expect(text).toMatch(
      /\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d \[error\] 29#29: \*\d+ connect\(\) failed \(111: Connection refused\) while connecting to upstream, client: \S+, server: app\.example\.com, request: "GET \/ HTTP\/1\.1", upstream: "http:\/\/172\.18\.0\.\d+:3000\/", host: "app\.example\.com"/,
    );
  });

  it('nginx: a failed certbot run leaves no certificate file, so nginx does not start', () => {
    const lab = webLab();
    edgeOf(lab).engine = 'nginx';
    const zone = lab.project.graph.dnsZones.find((candidate) => candidate.id === 'zone-plain');
    const record = zone?.records.find((candidate) => candidate.name === 'app');
    if (record === undefined) throw new Error('record expected');
    record.value = '198.51.100.7';
    const text = logs(lab, 'edge');
    expect(text).toContain('(authenticator: standalone)');
    expect(text).toMatch(
      /\[emerg\] 1#1: cannot load certificate "\/etc\/letsencrypt\/live\/app\.example\.com\/fullchain\.pem"/,
    );
    expect(text).not.toContain('start worker processes');
  });

  it('nginx: an upstream name that does not resolve stops it before it starts', () => {
    const lab = webLab();
    const edge = edgeOf(lab);
    edge.engine = 'nginx';
    const api = nodeOf(lab, 'api');
    api.placement = api.placement === null ? null : { ...api.placement, dockerNetworkIds: [] };
    const text = logs(lab, 'edge');
    expect(text).toMatch(/\[emerg\] 1#1: host not found in upstream "api:3000"/);
    expect(text).not.toContain('start worker processes');
  });

  it('traefik: logfmt with the dial error', () => {
    const lab = webLab();
    loopbackApi(lab);
    edgeOf(lab).engine = 'traefik';
    const text = logs(lab, 'edge');
    expect(text).toContain('level=info msg="Configuration loaded from flags."');
    expect(text).toMatch(
      /level=error msg="'502 Bad Gateway' caused by: dial tcp 172\.18\.0\.\d+:3000: connect: connection refused"/,
    );
  });

  it('postgres prints its readiness line', () => {
    expect(logs(webLab(), 'postgres')).toContain('database system is ready to accept connections');
  });

  it('is deterministic and honours --tail', () => {
    const lab = webLab();
    expect(logs(lab, 'edge')).toBe(logs(lab, 'edge'));
    const tail = runCommand(onHost(lab.project, lab.host), 'docker logs --tail 1 edge').output;
    expect(tail.split('\n')).toHaveLength(1);
    expect(logs(lab, 'edge').endsWith(tail)).toBe(true);
  });

  it('appends simulation events of that service', () => {
    const lab = webLab();
    const api = nodeOf(lab, 'api');
    const ctx = {
      ...onHost(lab.project, lab.host),
      simEvents: [
        {
          t: 12,
          kind: 'chaos' as const,
          text: 'api killed',
          at: { type: 'service' as const, id: api.id },
        },
        { t: 13, kind: 'chaos' as const, text: 'other', at: { type: 'service' as const, id: 'x' } },
      ],
    };
    const lines = runCommand(ctx, 'docker logs api').output.split('\n');
    expect(lines.at(-1)).toContain('exited with code 137');
    expect(lines).toHaveLength(2);
  });

  it('says where the service really runs when it is not on this server', () => {
    const lab = webLab();
    const ctx = onHost(lab.project, lab.host);
    const missing = runCommand(ctx, 'docker logs nothing');
    expect(missing.output).toContain('Error response from daemon: No such container: nothing');
    expect(missing.failure).not.toBeNull();
  });

  it('is refused on the laptop', () => {
    const { project } = webLab();
    const result = runCommand(
      { project, vantage: { kind: 'laptop' }, laptopIp: '192.0.2.10', environmentId: null },
      'docker logs edge',
    );
    expect(result.failure).not.toBeNull();
  });
});

describe('kubectl logs', () => {
  it('reads a pod and a deployment with the same content', () => {
    const { project, host } = kubernetesLab();
    const ctx = onHost(project, host);
    const pods = runCommand(ctx, 'kubectl get pods -n production').output;
    const pod = /(api-\S+)/.exec(pods)?.[1] ?? '';
    const byPod = runCommand(ctx, `kubectl logs ${pod} -n production`);
    const byDeploy = runCommand(ctx, 'kubectl logs deploy/api -n production');
    expect(byPod.failure).toBeNull();
    expect(byPod.output).toContain('listening on 0.0.0.0:3000');
    expect(byDeploy.output).toBe(byPod.output);
    expect(runCommand(ctx, 'kubectl logs nope -n production').failure).not.toBeNull();
  });
});
