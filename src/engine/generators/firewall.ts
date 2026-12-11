import { DOCKER_UFW_DOCS } from '../audit/rules/helpers';
import type { FirewallRule, Host, InfraGraph } from '../model/types';
import { securityGroupHost } from '../net/securityGroup';
import { envPrefix } from './groups';
import type { GeneratorNote } from './types';
import { LineWriter } from './writer';

const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

const ANYONE = '0.0.0.0/0';

const portRange = (rule: FirewallRule, separator: string): string =>
  rule.ports.from === rule.ports.to
    ? String(rule.ports.from)
    : `${String(rule.ports.from)}${separator}${String(rule.ports.to)}`;

export function ufwScript(graph: InfraGraph, host: Host, notes: GeneratorNote[]): string {
  const w = new LineWriter();
  w.line('#!/usr/bin/env sh');
  w.line(`# ufw rules of ${host.name}. Run on the server as root.`);
  w.line('set -eu');
  w.line();
  w.line('ufw --force reset');
  w.line('ufw default deny incoming');
  w.line('ufw default allow outgoing');
  w.line();
  for (const rule of host.hostFirewall.inbound) {
    const ports = portRange(rule, ':');
    const comment = `comment ${shellQuote(rule.description)}`;
    if (rule.source === ANYONE) {
      w.line(`ufw allow ${ports}/${rule.protocol} ${comment}`);
    } else {
      w.line(
        `ufw allow from ${rule.source} to any port ${ports} proto ${rule.protocol} ${comment}`,
      );
    }
  }
  w.line();
  w.line('ufw --force enable');

  const publishes = graph.nodes.flatMap((node) =>
    node.placement?.hostId === host.id
      ? node.placement.publish
          .filter((publish) => publish.hostAddress !== '127.0.0.1')
          .map((publish) => `${String(publish.hostPort)}/${publish.protocol} (${node.name})`)
      : [],
  );
  if (publishes.length > 0) {
    w.line();
    w.line('# Docker publishes these ports through its own iptables rules, which are checked');
    w.line('# before ufw, so the rules above do not filter them:');
    for (const entry of publishes) w.line(`#   ${entry}`);
    w.line(`# ${DOCKER_UFW_DOCS}`);
  }

  const keepsSsh = host.hostFirewall.inbound.some(
    (rule) => rule.protocol === 'tcp' && rule.ports.from <= 22 && rule.ports.to >= 22,
  );
  if (!keepsSsh) {
    notes.push({
      message: `ufw.sh on ${host.name} has no rule for 22/tcp: enabling it would lock you out over SSH.`,
      at: { type: 'host', id: host.id },
    });
  }
  return w.toString();
}

export function cloudFirewallScript(host: Host): string {
  const w = new LineWriter();
  const rules = host.cloudFirewall.inbound;
  w.line('#!/usr/bin/env sh');
  w.line(`# Cloud firewall of ${host.name} (${host.provider}).`);
  w.line('# A reference for the provider CLI, not something to run blindly: check the');
  w.line('# result against what already exists in your account.');
  w.line('set -eu');
  w.line();
  if (host.provider === 'hetzner') {
    w.line(`hcloud firewall create --name ${host.name}-fw`);
    for (const rule of rules) {
      w.line(
        `hcloud firewall add-rule ${host.name}-fw --direction in --protocol ${rule.protocol} --port ${portRange(rule, '-')} --source-ips ${rule.source} --description ${shellQuote(rule.description)}`,
      );
    }
    w.line(`hcloud firewall apply-to-resource ${host.name}-fw --type server --server ${host.name}`);
  } else if (host.provider === 'aws') {
    w.line('# Set SECURITY_GROUP_ID to the security group attached to the instance.');
    for (const rule of rules) {
      const group = securityGroupHost(rule.source);
      const source =
        group === null
          ? `--cidr ${rule.source}`
          : `--source-group "$${envPrefix(group)}_SECURITY_GROUP_ID"`;
      if (group !== null) {
        w.line(`# Set ${envPrefix(group)}_SECURITY_GROUP_ID to the security group of ${group}.`);
      }
      w.line(
        `aws ec2 authorize-security-group-ingress --group-id "$SECURITY_GROUP_ID" --protocol ${rule.protocol} --port ${portRange(rule, '-')} ${source}`,
      );
    }
  } else if (host.provider === 'digitalocean') {
    w.line('# Set DROPLET_ID to the droplet that should get this firewall.');
    const inbound = rules
      .map(
        (rule) => `protocol:${rule.protocol},ports:${portRange(rule, '-')},address:${rule.source}`,
      )
      .join(' ');
    w.line(
      `doctl compute firewall create --name ${host.name}-fw${inbound === '' ? '' : ` --inbound-rules "${inbound}"`} --droplet-ids "$DROPLET_ID"`,
    );
  }
  return w.toString();
}
