import { publishAddressProblem } from '../../graph/validation';
import { trace } from '../../reachability/trace';
import { firewallAllows } from '../../reachability/cloudFirewall';
import type { TraceRequest } from '../../reachability/types';
import type { AuditFinding, AuditRule } from '../types';
import { DOCKER_UFW_DOCS } from './helpers';

export const dockerBypassesUfw: AuditRule = {
  id: 'docker-bypasses-ufw',
  severity: 'warning',
  title: 'Docker bypasses ufw',
  rationale:
    "Docker adds its own iptables rules that packets hit before ufw's, so a published port is open even when ufw has no rule for it.",
  docsUrl: DOCKER_UFW_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const host of graph.hosts) {
      if (host.publicIp === null || !host.hostFirewall.enabled) continue;
      for (const node of graph.nodes) {
        if (node.placement?.hostId !== host.id) continue;
        for (const publish of node.placement.publish) {
          const exposed =
            publish.hostAddress === '0.0.0.0' || publish.hostAddress === host.publicIp;
          if (
            !exposed ||
            publish.protocol !== 'tcp' ||
            publishAddressProblem(host, publish) !== null
          ) {
            continue;
          }
          if (firewallAllows(host.hostFirewall, publish.hostPort, 'tcp', ['0.0.0.0/0'])) continue;
          const request: TraceRequest = {
            source: { kind: 'internet' },
            target: `tcp://${host.publicIp}:${String(publish.hostPort)}`,
          };
          if (trace(graph, request).outcome.kind !== 'reached') continue;
          findings.push({
            ruleId: 'docker-bypasses-ufw',
            severity: 'warning',
            message: `ufw on ${host.name} doesn't allow ${String(publish.hostPort)}/tcp, yet ${node.name} is reachable there: Docker's rules bypass ufw.`,
            fix: "If it shouldn't be public, publish on 127.0.0.1 (and put a proxy in front), filter it in Docker's DOCKER-USER iptables chain (the ufw-docker tool wires ufw rules into it), or close it in the cloud firewall, which sits outside the server.",
            docsUrl: DOCKER_UFW_DOCS,
            at: [
              { type: 'host', id: host.id },
              { type: 'service', id: node.id },
            ],
            trace: request,
          });
        }
      }
    }
    return findings;
  },
};
