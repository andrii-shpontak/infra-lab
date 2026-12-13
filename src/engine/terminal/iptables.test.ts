import { describe, expect, it } from 'vitest';
import { pub } from '../testing';
import { runCommand } from './run';
import { kubernetesLab, laptop, onHost, webLab } from './testProject';

const ipt = (lab: ReturnType<typeof webLab>, line: string) =>
  runCommand(onHost(lab.project, lab.host), line);

describe('iptables', () => {
  it('ufw on: DROP policies, Docker chains before the ufw chains, ufw rules', () => {
    const lines = ipt(webLab(), 'iptables -S').output.split('\n');
    expect(lines).toEqual(
      expect.arrayContaining([
        '-P INPUT DROP',
        '-P FORWARD DROP',
        '-P OUTPUT ACCEPT',
        '-N DOCKER-USER',
        '-A DOCKER-USER -j RETURN',
        '-A ufw-user-input -s 203.0.113.9/32 -p tcp -m tcp --dport 22 -j ACCEPT',
      ]),
    );
    const at = (rule: string): number => lines.indexOf(rule);
    expect(at('-A FORWARD -j DOCKER-USER')).toBeLessThan(
      at('-A FORWARD -j ufw-before-logging-forward'),
    );
    expect(at('-A FORWARD -j DOCKER-ISOLATION-STAGE-1')).toBeLessThan(
      at('-A FORWARD -j ufw-before-logging-forward'),
    );
    expect(lines.some((line) => line.startsWith('# note:'))).toBe(true);
  });

  it('ufw off: every policy is ACCEPT', () => {
    const lab = webLab();
    lab.host.hostFirewall.enabled = false;
    const text = ipt(lab, 'sudo iptables -S').output;
    expect(text).toContain('-P INPUT ACCEPT');
    expect(text).toContain('-P FORWARD ACCEPT');
    expect(text).not.toContain('ufw-user-input');
  });

  it('published 0.0.0.0 port: ACCEPT in DOCKER and a DNAT without -d, matching ip addr', () => {
    const lab = webLab();
    const api = lab.project.graph.nodes.find((node) => node.name === 'api');
    if (api?.placement == null) throw new Error('api expected');
    api.placement.publish = [pub(5432, 3000)];
    const filter = ipt(lab, 'iptables -S DOCKER').output;
    const bridge = /-i (br-[0-9a-f]{12}) -o \1/.exec(filter)?.[1];
    expect(filter).toMatch(
      /-A DOCKER -d 172\.18\.0\.\d+\/32 ! -i br-\w+ -o br-\w+ -p tcp -m tcp --dport 3000 -j ACCEPT/,
    );
    const nat = ipt(lab, 'iptables -t nat -S DOCKER').output;
    expect(nat).toMatch(
      /^-A DOCKER ! -i br-\w+ -p tcp -m tcp --dport 5432 -j DNAT --to-destination 172\.18\.0\.\d+:3000$/m,
    );
    expect(ipt(lab, 'ip addr').output).toContain(bridge ?? 'missing');
    expect(ipt(lab, 'docker network ls').output).toContain((bridge ?? '').slice(3));
  });

  it('published 127.0.0.1 port: DNAT with -d 127.0.0.1/32', () => {
    const lab = webLab();
    const api = lab.project.graph.nodes.find((node) => node.name === 'api');
    if (api?.placement == null) throw new Error('api expected');
    api.placement.publish = [pub(5432, 3000, '127.0.0.1')];
    expect(ipt(lab, 'iptables -t nat -S DOCKER').output).toMatch(
      /^-A DOCKER -d 127\.0\.0\.1\/32 ! -i br-\w+ -p tcp -m tcp --dport 5432 -j DNAT/m,
    );
  });

  it('-L points at -S, an unknown chain and the laptop and clusters fail', () => {
    const lab = webLab();
    expect(ipt(lab, 'iptables -L').output).toContain('Use -S here');
    expect(ipt(lab, 'iptables -S NOPE').failure).not.toBeNull();
    expect(runCommand(laptop(lab.project), 'iptables -S').failure).not.toBeNull();
    const k8s = kubernetesLab();
    expect(runCommand(onHost(k8s.project, k8s.host), 'iptables -S').failure).not.toBeNull();
  });
});
