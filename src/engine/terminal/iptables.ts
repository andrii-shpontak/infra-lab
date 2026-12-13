import { containerAddresses } from '../graph/derived';
import { isCluster } from '../graph/kubernetes';
import { publishAddressProblem } from '../graph/validation';
import type { Host, PortPublish } from '../model/types';
import { formatIpv4, parseCidr } from '../net/ipv4';
import { bridgeName } from './format';
import { onServer } from './host';
import { failure, output, type TerminalContext, type TerminalResult } from './types';

interface Table {
  policies: [string, string][];
  /** Chains beyond the built-in ones, in creation order. */
  chains: string[];
  rules: { chain: string; text: string }[];
}

interface Bridge {
  name: string;
  cidr: string;
}

const NOTE = [
  '# note: Docker writes its own rules into FORWARD and the nat table, ahead of the ufw chains, so a published port is open even with "ufw deny".',
  '# note: To close it, filter in DOCKER-USER (ufw-docker), publish on 127.0.0.1, or use the cloud firewall.',
];

function bridgesOf(host: Host): Bridge[] {
  const result: Bridge[] = [{ name: 'docker0', cidr: '172.17.0.0/16' }];
  for (const network of host.dockerNetworks) {
    const cidr = parseCidr(network.cidr);
    if (cidr === null) continue;
    result.push({
      name: bridgeName(network.id),
      cidr: `${formatIpv4(cidr.network)}/${String(cidr.prefix)}`,
    });
  }
  return result;
}

interface Publication {
  publish: PortPublish;
  ip: string;
  bridge: string;
}

/** Published ports of containers that started, with the address the container has on its first Docker network. */
function publicationsOf(ctx: TerminalContext, host: Host): Publication[] {
  const graph = ctx.project.graph;
  const addresses = containerAddresses(graph);
  const result: Publication[] = [];
  for (const node of graph.nodes) {
    const placement = node.placement;
    if (placement?.hostId !== host.id) continue;
    if (placement.publish.some((publish) => publishAddressProblem(host, publish) !== null))
      continue;
    const address = addresses.get(node.id)?.[0];
    if (address === undefined) continue;
    for (const publish of placement.publish) {
      result.push({ publish, ip: address.ip, bridge: bridgeName(address.dockerNetworkId) });
    }
  }
  return result;
}

const matchOf = (protocol: string, port: number): string =>
  `-p ${protocol} -m ${protocol} --dport ${String(port)}`;

function ufwRule(rule: Host['hostFirewall']['inbound'][number]): string {
  const ports =
    rule.ports.from === rule.ports.to
      ? matchOf(rule.protocol, rule.ports.from)
      : `-p ${rule.protocol} -m multiport --dports ${String(rule.ports.from)}:${String(rule.ports.to)}`;
  const source =
    rule.source === '0.0.0.0/0' || rule.source.startsWith('sg:') ? '' : `-s ${rule.source} `;
  return `${source}${ports} -j ACCEPT`;
}

function filterTable(ctx: TerminalContext, host: Host): Table {
  const ufw = host.hostFirewall.enabled;
  const policy = ufw ? 'DROP' : 'ACCEPT';
  const bridges = bridgesOf(host);
  const rules: Table['rules'] = [];
  const add = (chain: string, text: string): void => {
    rules.push({ chain, text });
  };
  const chains = ['DOCKER', 'DOCKER-ISOLATION-STAGE-1', 'DOCKER-ISOLATION-STAGE-2', 'DOCKER-USER'];
  if (ufw) {
    chains.push(
      'ufw-before-forward',
      'ufw-before-input',
      'ufw-before-logging-forward',
      'ufw-before-logging-input',
      'ufw-user-forward',
      'ufw-user-input',
    );
    add('INPUT', '-j ufw-before-logging-input');
    add('INPUT', '-j ufw-before-input');
    add('INPUT', '-j ufw-user-input');
  }
  add('FORWARD', '-j DOCKER-USER');
  add('FORWARD', '-j DOCKER-ISOLATION-STAGE-1');
  for (const { name } of bridges) {
    add('FORWARD', `-o ${name} -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT`);
    add('FORWARD', `-o ${name} -j DOCKER`);
    add('FORWARD', `-i ${name} ! -o ${name} -j ACCEPT`);
    add('FORWARD', `-i ${name} -o ${name} -j ACCEPT`);
  }
  if (ufw) {
    add('FORWARD', '-j ufw-before-logging-forward');
    add('FORWARD', '-j ufw-before-forward');
    add('FORWARD', '-j ufw-user-forward');
  }
  for (const { publish, ip, bridge } of publicationsOf(ctx, host)) {
    add(
      'DOCKER',
      `-d ${ip}/32 ! -i ${bridge} -o ${bridge} ${matchOf(publish.protocol, publish.containerPort)} -j ACCEPT`,
    );
  }
  for (const { name } of bridges) {
    add('DOCKER-ISOLATION-STAGE-1', `-i ${name} ! -o ${name} -j DOCKER-ISOLATION-STAGE-2`);
  }
  add('DOCKER-ISOLATION-STAGE-1', '-j RETURN');
  for (const { name } of bridges) add('DOCKER-ISOLATION-STAGE-2', `-o ${name} -j DROP`);
  add('DOCKER-ISOLATION-STAGE-2', '-j RETURN');
  add('DOCKER-USER', '-j RETURN');
  if (ufw) {
    add('ufw-before-input', '-i lo -j ACCEPT');
    add('ufw-before-input', '-m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT');
    add('ufw-before-forward', '-m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT');
    for (const rule of host.hostFirewall.inbound) add('ufw-user-input', ufwRule(rule));
  }
  return {
    policies: [
      ['INPUT', policy],
      ['FORWARD', policy],
      ['OUTPUT', 'ACCEPT'],
    ],
    chains,
    rules,
  };
}

function natTable(ctx: TerminalContext, host: Host): Table {
  const bridges = bridgesOf(host);
  const publications = publicationsOf(ctx, host);
  const rules: Table['rules'] = [];
  const add = (chain: string, text: string): void => {
    rules.push({ chain, text });
  };
  add('PREROUTING', '-m addrtype --dst-type LOCAL -j DOCKER');
  add('OUTPUT', '! -d 127.0.0.0/8 -m addrtype --dst-type LOCAL -j DOCKER');
  for (const { name, cidr } of bridges) add('POSTROUTING', `-s ${cidr} ! -o ${name} -j MASQUERADE`);
  for (const { publish, ip } of publications) {
    add(
      'POSTROUTING',
      `-s ${ip}/32 -d ${ip}/32 ${matchOf(publish.protocol, publish.containerPort)} -j MASQUERADE`,
    );
  }
  for (const { name } of bridges) add('DOCKER', `-i ${name} -j RETURN`);
  for (const { publish, ip, bridge } of publications) {
    const destination = publish.hostAddress === '0.0.0.0' ? '' : `-d ${publish.hostAddress}/32 `;
    add(
      'DOCKER',
      `${destination}! -i ${bridge} ${matchOf(publish.protocol, publish.hostPort)} -j DNAT --to-destination ${ip}:${String(publish.containerPort)}`,
    );
  }
  return {
    policies: ['PREROUTING', 'INPUT', 'OUTPUT', 'POSTROUTING'].map((chain) => [chain, 'ACCEPT']),
    chains: ['DOCKER'],
    rules,
  };
}

function render(table: Table, chain: string | null): string[] | null {
  const order = [...table.policies.map(([name]) => name), ...table.chains];
  if (chain !== null && !order.includes(chain)) return null;
  const wanted = (name: string): boolean => chain === null || chain === name;
  const lines = [
    ...table.policies.filter(([name]) => wanted(name)).map(([name, p]) => `-P ${name} ${p}`),
    ...table.chains.filter(wanted).map((name) => `-N ${name}`),
  ];
  const sorted = table.rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => wanted(rule.chain))
    .sort((a, b) => order.indexOf(a.rule.chain) - order.indexOf(b.rule.chain) || a.index - b.index);
  return [...lines, ...sorted.map(({ rule }) => `-A ${rule.chain} ${rule.text}`)];
}

export function iptables(ctx: TerminalContext, args: string[]): TerminalResult {
  const target = onServer(ctx, 'iptables');
  if ('result' in target) return target.result;
  const { host } = target;
  if (isCluster(host)) {
    return failure(
      'bash: iptables: command not found',
      `${host.name} is a Kubernetes cluster: kube-proxy and the CNI manage its rules, and this terminal shows Docker hosts only.`,
    );
  }
  let tableName = 'filter';
  let mode: 'S' | 'L' | null = null;
  const words: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '-t') tableName = args[(index += 1)] ?? '';
    else if (arg === '-S') mode = 'S';
    else if (/^-[nvx]*L[nvx]*$/.test(arg)) mode = 'L';
    else if (!arg.startsWith('-')) words.push(arg);
  }
  if (mode === 'L') {
    return failure(
      'iptables: -L is not rendered here.',
      'Use -S here: it prints every rule as one line exactly as it is stored, which is also what you paste back into iptables.',
    );
  }
  if (mode === null) {
    return failure(
      'Usage: iptables [-t nat] -S [CHAIN]',
      'This terminal only reads the rules (-S); it does not change them.',
    );
  }
  if (tableName !== 'filter' && tableName !== 'nat') {
    return failure(
      `iptables v1.8.10 (nf_tables): can't initialize iptables table \`${tableName}': Table does not exist (do you need to insmod?)`,
      'Only the filter and nat tables are modelled: they hold the ufw rules and what Docker publishes.',
    );
  }
  const table = tableName === 'nat' ? natTable(ctx, host) : filterTable(ctx, host);
  const lines = render(table, words[0] ?? null);
  if (lines === null) {
    return failure(
      'iptables: No chain/target/match by that name.',
      `${tableName} has these chains: ${[...table.policies.map(([name]) => name), ...table.chains].join(', ')}.`,
    );
  }
  return output([...lines, ...NOTE].join('\n'));
}
