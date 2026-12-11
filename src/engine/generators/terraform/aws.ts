import type { AlbListener, Host, PrivateNetwork, Subnet } from '../../model/types';
import { securityGroupHost } from '../../net/securityGroup';
import { hostAt, addVariable, type TfContext } from './context';
import { Hcl, tfData, tfId, tfList, tfResource, tfStr } from './hcl';
import { AWS_SIZES, pickSize } from './sizes';

const ANYONE = '0.0.0.0/0';

const isAwsVpc = (network: PrivateNetwork): boolean =>
  network.kind === 'vpc' && network.provider === 'aws';

/** Security group rule descriptions accept a narrow character set: an apostrophe fails validate. */
const sgText = (text: string): string => text.replace(/[^0-9A-Za-z_ .:/()#,@[\]+=&;{}!$*-]/g, '-');

const nameTag = (name: string): string => `{ Name = ${tfStr(name)} }`;

interface Placed {
  network: PrivateNetwork;
  subnet: Subnet;
}

function subnetRef(network: PrivateNetwork, subnet: Subnet): string {
  return `aws_subnet.${tfId(network.name)}_${tfId(subnet.name)}.id`;
}

function placements(ctx: TfContext, host: Host): Placed[] {
  const placed: Placed[] = [];
  for (const iface of host.interfaces) {
    const network = ctx.graph.networks.find((candidate) => candidate.id === iface.networkId);
    const subnet = network?.subnets.find((candidate) => candidate.id === iface.subnetId);
    if (network !== undefined && subnet !== undefined && isAwsVpc(network)) {
      placed.push({ network, subnet });
    }
  }
  return placed;
}

function vpcRef(ctx: TfContext, host: Host, usesDefault: { value: boolean }): string {
  const [first] = placements(ctx, host);
  if (first !== undefined) return `aws_vpc.${tfId(first.network.name)}.id`;
  usesDefault.value = true;
  return 'data.aws_vpc.default.id';
}

function writeNetwork(ctx: TfContext, w: Hcl, network: PrivateNetwork): void {
  const id = tfId(network.name);
  const at = { type: 'network', id: network.id } as const;
  w.span(at, () => {
    w.block(tfResource('aws_vpc', id), () => {
      w.attrs([
        ['cidr_block', tfStr(network.cidr)],
        ['enable_dns_hostnames', 'true'],
        ['tags', nameTag(network.name)],
      ]);
    });
    for (const subnet of network.subnets) {
      w.line();
      w.block(tfResource('aws_subnet', `${id}_${tfId(subnet.name)}`), () => {
        w.attrs([
          ['vpc_id', `aws_vpc.${id}.id`],
          ['cidr_block', tfStr(subnet.cidr)],
          ['availability_zone', tfStr(subnet.availabilityZone)],
          ['map_public_ip_on_launch', String(subnet.route === 'internet-gateway')],
          ['tags', nameTag(subnet.name)],
        ]);
      });
    }
    if (network.internetGateway) {
      w.line();
      w.block(tfResource('aws_internet_gateway', id), () => {
        w.attrs([
          ['vpc_id', `aws_vpc.${id}.id`],
          ['tags', nameTag(network.name)],
        ]);
      });
    }
    const natSubnets = network.natGatewaySubnetIds
      .map((subnetId) => network.subnets.find((subnet) => subnet.id === subnetId))
      .filter((subnet): subnet is Subnet => subnet !== undefined);
    for (const subnet of natSubnets) {
      const name = `${id}_${tfId(subnet.name)}`;
      w.line();
      w.block(tfResource('aws_eip', name), () => {
        w.attrs([
          ['domain', tfStr('vpc')],
          ['tags', nameTag(`${network.name}-${subnet.name}`)],
        ]);
      });
      w.line();
      w.block(tfResource('aws_nat_gateway', name), () => {
        w.attrs([
          ['allocation_id', `aws_eip.${name}.id`],
          ['subnet_id', subnetRef(network, subnet)],
          ['tags', nameTag(`${network.name}-${subnet.name}`)],
          ...(network.internetGateway
            ? [['depends_on', tfList([`aws_internet_gateway.${id}`])] as const]
            : []),
        ]);
      });
    }

    const publicSubnets = network.subnets.filter((subnet) => subnet.route === 'internet-gateway');
    if (publicSubnets.length > 0 && network.internetGateway) {
      w.line();
      w.block(tfResource('aws_route_table', `${id}_public`), () => {
        w.attrs([
          ['vpc_id', `aws_vpc.${id}.id`],
          ['tags', nameTag(`${network.name}-public`)],
        ]);
        w.line();
        w.block('route', () => {
          w.attrs([
            ['cidr_block', tfStr(ANYONE)],
            ['gateway_id', `aws_internet_gateway.${id}.id`],
          ]);
        });
      });
      for (const subnet of publicSubnets) {
        w.line();
        w.block(tfResource('aws_route_table_association', `${id}_${tfId(subnet.name)}`), () => {
          w.attrs([
            ['subnet_id', subnetRef(network, subnet)],
            ['route_table_id', `aws_route_table.${id}_public.id`],
          ]);
        });
      }
    } else if (publicSubnets.length > 0) {
      ctx.notes.push({
        message: `${network.name} has subnets routed to an internet gateway but no gateway attached, so Terraform leaves them on the main route table (local traffic only).`,
        at,
      });
    }

    const privateSubnets = network.subnets.filter((subnet) => subnet.route === 'nat-gateway');
    const natFor = (subnet: Subnet): Subnet | undefined =>
      natSubnets.find((nat) => nat.availabilityZone === subnet.availabilityZone) ?? natSubnets[0];
    for (const nat of natSubnets) {
      const members = privateSubnets.filter((subnet) => natFor(subnet) === nat);
      if (members.length === 0) continue;
      const natName = `${id}_${tfId(nat.name)}`;
      w.line();
      w.block(tfResource('aws_route_table', `${id}_nat_${tfId(nat.name)}`), () => {
        w.attrs([
          ['vpc_id', `aws_vpc.${id}.id`],
          ['tags', nameTag(`${network.name}-via-${nat.name}`)],
        ]);
        w.line();
        w.block('route', () => {
          w.attrs([
            ['cidr_block', tfStr(ANYONE)],
            ['nat_gateway_id', `aws_nat_gateway.${natName}.id`],
          ]);
        });
      });
      for (const subnet of members) {
        w.line();
        w.block(tfResource('aws_route_table_association', `${id}_${tfId(subnet.name)}`), () => {
          w.attrs([
            ['subnet_id', subnetRef(network, subnet)],
            ['route_table_id', `aws_route_table.${id}_nat_${tfId(nat.name)}.id`],
          ]);
        });
      }
    }
    if (privateSubnets.length > 0 && natSubnets.length === 0) {
      ctx.notes.push({
        message: `${network.name} has subnets routed to a NAT gateway but no NAT gateway is placed, so Terraform leaves them on the main route table (no internet).`,
        at,
      });
    }
  });
}

function writeSecurityGroup(
  ctx: TfContext,
  w: Hcl,
  host: Host,
  usesDefault: { value: boolean },
): void {
  const id = tfId(host.name);
  w.span(hostAt(host.id), () => {
    w.block(tfResource('aws_security_group', id), () => {
      w.attrs([
        ['name', tfStr(host.name)],
        ['description', tfStr(`Security group of ${host.name}`)],
        ['vpc_id', vpcRef(ctx, host, usesDefault)],
        ['tags', nameTag(host.name)],
      ]);
    });
    host.cloudFirewall.inbound.forEach((rule, index) => {
      w.line();
      const group = securityGroupHost(rule.source);
      const target = group === null ? undefined : ctx.graph.hosts.find((h) => h.name === group);
      if (group !== null && (target === undefined || target.provider !== 'aws')) {
        w.comment(`${rule.description}: sg:${group} names a server that has no security group`);
        return;
      }
      w.block(tfResource('aws_security_group_rule', `${id}_in_${String(index + 1)}`), () => {
        w.attrs([
          ['type', tfStr('ingress')],
          ['security_group_id', `aws_security_group.${id}.id`],
          ['protocol', tfStr(rule.protocol)],
          ['from_port', String(rule.ports.from)],
          ['to_port', String(rule.ports.to)],
          target !== undefined
            ? ['source_security_group_id', `aws_security_group.${tfId(target.name)}.id`]
            : [
                rule.source.includes(':') ? 'ipv6_cidr_blocks' : 'cidr_blocks',
                tfList([tfStr(rule.source)]),
              ],
          ['description', tfStr(sgText(rule.description))],
        ]);
      });
    });
    w.line();
    w.block(tfResource('aws_security_group_rule', `${id}_egress`), () => {
      w.attrs([
        ['type', tfStr('egress')],
        ['security_group_id', `aws_security_group.${id}.id`],
        ['protocol', tfStr('-1')],
        ['from_port', '0'],
        ['to_port', '0'],
        ['cidr_blocks', tfList([tfStr(ANYONE)])],
      ]);
    });
  });
}

function writeInstance(ctx: TfContext, w: Hcl, host: Host): void {
  const id = tfId(host.name);
  const size = pickSize(AWS_SIZES, host.size);
  if (!size.fits) {
    ctx.notes.push({
      message: `${host.name} wants ${String(host.size.cpu)} vCPU and ${String(host.size.memoryMb)} MB, more than the largest size this generator knows (${size.name}): edit instance_type by hand.`,
      at: hostAt(host.id),
    });
  }
  const [placed, ...extra] = placements(ctx, host);
  if (extra.length > 0) {
    ctx.notes.push({
      message: `${host.name} has several network interfaces; the instance resource uses the first one (${placed?.subnet.name ?? ''}).`,
      at: hostAt(host.id),
    });
  }
  const iface = host.interfaces.find((candidate) => candidate.subnetId === placed?.subnet.id);
  w.span(hostAt(host.id), () => {
    w.block(tfResource('aws_instance', id), () => {
      w.attrs([
        ['ami', 'data.aws_ami.ubuntu.id'],
        ['instance_type', tfStr(size.name)],
        ['key_name', 'aws_key_pair.default.key_name'],
        ...(placed === undefined
          ? []
          : [['subnet_id', subnetRef(placed.network, placed.subnet)] as const]),
        ...(placed === undefined || iface === undefined
          ? []
          : [['private_ip', tfStr(iface.ip)] as const]),
        ['associate_public_ip_address', String(host.publicIp !== null)],
        ['vpc_security_group_ids', tfList([`aws_security_group.${id}.id`])],
        ['tags', nameTag(host.name)],
      ]);
    });
  });
  if (host.publicIp !== null) {
    ctx.valueRefs.set(host.publicIp, `aws_instance.${id}.public_ip`);
    ctx.outputs.push({
      name: `${id}_public_ip`,
      value: `aws_instance.${id}.public_ip`,
      description: `Public IPv4 address of ${host.name}`,
      at: hostAt(host.id),
    });
  }
}

function writeListener(
  ctx: TfContext,
  w: Hcl,
  alb: Host,
  listener: AlbListener,
  usesDefault: { value: boolean },
): void {
  const albId = tfId(alb.name);
  const name = `${albId}_${String(listener.port)}`;
  const [firstTarget] = listener.targets;
  const instances = listener.targets.filter((target) => {
    const host = ctx.graph.hosts.find((candidate) => candidate.id === target.hostId);
    return host?.provider === 'aws' && host.kind === 'server';
  });
  const forwards = !listener.redirectToHttps && instances.length > 0;
  if (listener.targets.length > instances.length) {
    ctx.notes.push({
      message: `${alb.name}:${String(listener.port)} forwards to a target that is not an EC2 instance of this project: Terraform registers only the instances it creates.`,
      at: hostAt(alb.id),
    });
  }

  w.span(hostAt(alb.id), () => {
    if (forwards) {
      w.block(tfResource('aws_lb_target_group', name), () => {
        w.attrs([
          ['name', tfStr(`${alb.name}-${String(listener.port)}`.slice(0, 32))],
          ['port', String(firstTarget?.port ?? 80)],
          ['protocol', tfStr('HTTP')],
          ['target_type', tfStr('instance')],
          ['vpc_id', vpcRef(ctx, alb, usesDefault)],
        ]);
        w.line();
        w.block('health_check', () => {
          w.attrs([['path', tfStr(listener.healthCheckPath)]]);
        });
      });
      for (const target of instances) {
        const host = ctx.graph.hosts.find((candidate) => candidate.id === target.hostId);
        if (host === undefined) continue;
        w.line();
        w.block(tfResource('aws_lb_target_group_attachment', `${name}_${tfId(host.name)}`), () => {
          w.attrs([
            ['target_group_arn', `aws_lb_target_group.${name}.arn`],
            ['target_id', `aws_instance.${tfId(host.name)}.id`],
            ['port', String(target.port)],
          ]);
        });
      }
      w.line();
    }
    const https = listener.protocol === 'https';
    let certificate = '';
    if (https && listener.certificateDomain !== null) {
      certificate = `data.aws_acm_certificate.${name}.arn`;
      w.block(tfData('aws_acm_certificate', name), () => {
        w.attrs([
          ['domain', tfStr(listener.certificateDomain ?? '')],
          ['statuses', tfList([tfStr('ISSUED')])],
          ['most_recent', 'true'],
        ]);
      });
      w.line();
    } else if (https) {
      const variable = `${name}_certificate_arn`;
      certificate = `var.${variable}`;
      addVariable(ctx, {
        name: variable,
        description: `ARN of the ACM certificate for ${alb.name}:${String(listener.port)}`,
        sensitive: false,
      });
      ctx.notes.push({
        message: `${alb.name}:${String(listener.port)} is HTTPS without a certificate domain: set the ${variable} variable to an ACM certificate ARN.`,
        at: hostAt(alb.id),
      });
    }
    w.block(tfResource('aws_lb_listener', name), () => {
      w.attrs([
        ['load_balancer_arn', `aws_lb.${albId}.arn`],
        ['port', String(listener.port)],
        ['protocol', tfStr(listener.protocol.toUpperCase())],
        ...(https
          ? [
              ['ssl_policy', tfStr('ELBSecurityPolicy-TLS13-1-2-2021-06')] as const,
              ['certificate_arn', certificate] as const,
            ]
          : []),
      ]);
      w.line();
      w.block('default_action', () => {
        if (listener.redirectToHttps) {
          w.attrs([['type', tfStr('redirect')]]);
          w.line();
          w.block('redirect', () => {
            w.attrs([
              ['port', tfStr('443')],
              ['protocol', tfStr('HTTPS')],
              ['status_code', tfStr('HTTP_301')],
            ]);
          });
        } else if (forwards) {
          w.attrs([
            ['type', tfStr('forward')],
            ['target_group_arn', `aws_lb_target_group.${name}.arn`],
          ]);
        } else {
          w.attrs([['type', tfStr('fixed-response')]]);
          w.line();
          w.block('fixed_response', () => {
            w.attrs([
              ['content_type', tfStr('text/plain')],
              ['message_body', tfStr('No targets')],
              ['status_code', tfStr('503')],
            ]);
          });
        }
      });
    });
  });
}

function writeLoadBalancer(
  ctx: TfContext,
  w: Hcl,
  host: Host,
  usesDefault: { value: boolean },
): void {
  const id = tfId(host.name);
  const subnets = placements(ctx, host).map((placed) => subnetRef(placed.network, placed.subnet));
  if (subnets.length < 2) {
    ctx.notes.push({
      message: `${host.name} is in fewer than two subnets: an Application Load Balancer needs subnets in at least two availability zones, so apply will fail until you add one.`,
      at: hostAt(host.id),
    });
  }
  w.span(hostAt(host.id), () => {
    w.block(tfResource('aws_lb', id), () => {
      w.attrs([
        ['name', tfStr(host.name.slice(0, 32))],
        ['load_balancer_type', tfStr('application')],
        ['internal', 'false'],
        ['subnets', tfList(subnets)],
        ['security_groups', tfList([`aws_security_group.${id}.id`])],
      ]);
    });
  });
  if (host.endpoint !== null) {
    ctx.valueRefs.set(host.endpoint, `aws_lb.${id}.dns_name`);
    ctx.outputs.push({
      name: `${id}_dns_name`,
      value: `aws_lb.${id}.dns_name`,
      description: `DNS name of the ${host.name} load balancer`,
      at: hostAt(host.id),
    });
  }
  for (const listener of host.listeners) {
    w.line();
    writeListener(ctx, w, host, listener, usesDefault);
  }
}

function writeDatabase(ctx: TfContext, w: Hcl, host: Host): void {
  const id = tfId(host.name);
  const database = ctx.graph.nodes.find(
    (node) => node.kind === 'database' && node.placement?.hostId === host.id,
  );
  const engine = database?.kind === 'database' ? database.engine : 'postgres';
  if (engine !== 'postgres' && engine !== 'mysql') {
    ctx.notes.push({
      message: `${host.name} holds a ${engine} database, which RDS does not offer: Terraform creates a PostgreSQL instance instead, change engine if you meant something else.`,
      at: hostAt(host.id),
    });
  }
  const version =
    database?.kind === 'database' && /^\d+(\.\d+)*$/.test(database.version)
      ? database.version
      : null;
  const subnets = placements(ctx, host).map((placed) => subnetRef(placed.network, placed.subnet));
  const volume = database?.kind === 'database' ? database.volume : null;
  w.span(hostAt(host.id), () => {
    if (subnets.length > 0) {
      w.block(tfResource('aws_db_subnet_group', id), () => {
        w.attrs([
          ['name', tfStr(host.name)],
          ['subnet_ids', tfList(subnets)],
        ]);
      });
      w.line();
    }
    w.block(tfResource('aws_db_instance', id), () => {
      w.attrs([
        ['identifier', tfStr(host.name)],
        ['engine', tfStr(engine === 'mysql' ? 'mysql' : 'postgres')],
        ...(version === null ? [] : [['engine_version', tfStr(version)] as const]),
        ['instance_class', tfStr(`db.${pickSize(AWS_SIZES, host.size).name}`)],
        ['allocated_storage', String(volume?.sizeGb ?? 20)],
        ['storage_encrypted', 'true'],
        ['username', tfStr('app')],
        ['manage_master_user_password', 'true'],
        ...(subnets.length > 0
          ? [['db_subnet_group_name', `aws_db_subnet_group.${id}.name`] as const]
          : []),
        ['vpc_security_group_ids', tfList([`aws_security_group.${id}.id`])],
        ['publicly_accessible', String(host.publiclyAccessible)],
        ['skip_final_snapshot', 'true'],
      ]);
    });
  });
  if (host.endpoint !== null) {
    ctx.valueRefs.set(host.endpoint, `aws_db_instance.${id}.address`);
    ctx.outputs.push({
      name: `${id}_endpoint`,
      value: `aws_db_instance.${id}.address`,
      description: `Endpoint of the ${host.name} database`,
      at: hostAt(host.id),
    });
  }
}

function writeEks(ctx: TfContext, w: Hcl, host: Host): void {
  const cluster = host.kubernetes;
  if (cluster === null) return;
  const id = tfId(host.name);
  let subnets = placements(ctx, host).map((placed) => subnetRef(placed.network, placed.subnet));
  if (subnets.length === 0) {
    const vpc = ctx.graph.networks.find(
      (network) => isAwsVpc(network) && network.subnets.length > 0,
    );
    subnets = (vpc?.subnets ?? []).map((subnet) =>
      vpc === undefined ? '' : subnetRef(vpc, subnet),
    );
  }
  let subnetIds = tfList(subnets);
  if (subnets.length === 0) {
    const variable = `${id}_subnet_ids`;
    subnetIds = `var.${variable}`;
    addVariable(ctx, {
      name: variable,
      description: `Subnet ids (two availability zones) for the ${host.name} EKS cluster`,
      sensitive: false,
      type: 'list(string)',
    });
  }
  w.span(hostAt(host.id), () => {
    w.block(tfResource('aws_iam_role', `${id}_cluster`), () => {
      w.attrs([
        ['name', tfStr(`${host.name}-cluster`)],
        [
          'assume_role_policy',
          'jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Principal = { Service = "eks.amazonaws.com" }, Action = "sts:AssumeRole" }] })',
        ],
      ]);
    });
    w.line();
    w.block(tfResource('aws_iam_role_policy_attachment', `${id}_cluster`), () => {
      w.attrs([
        ['role', `aws_iam_role.${id}_cluster.name`],
        ['policy_arn', tfStr('arn:aws:iam::aws:policy/AmazonEKSClusterPolicy')],
      ]);
    });
    w.line();
    w.block(tfResource('aws_eks_cluster', id), () => {
      w.attrs([
        ['name', tfStr(host.name)],
        ['version', tfStr(cluster.version)],
        ['role_arn', `aws_iam_role.${id}_cluster.arn`],
        ['depends_on', tfList([`aws_iam_role_policy_attachment.${id}_cluster`])],
      ]);
      w.line();
      w.block('vpc_config', () => {
        w.attrs([['subnet_ids', subnetIds]]);
      });
    });
  });
  ctx.outputs.push({
    name: `${id}_endpoint`,
    value: `aws_eks_cluster.${id}.endpoint`,
    description: `API endpoint of the ${host.name} cluster`,
    at: hostAt(host.id),
  });
  ctx.notes.push({
    message: `${host.name}: Terraform creates the EKS control plane only. Node groups (${cluster.nodePools.map((pool) => pool.name).join(', ')}) need an IAM node role and aws_eks_node_group: see https://docs.aws.amazon.com/eks/latest/userguide/create-managed-node-group.html.`,
    at: hostAt(host.id),
  });
}

export function awsFile(ctx: TfContext): Hcl | null {
  const { graph } = ctx;
  const hosts = graph.hosts.filter((host) => host.provider === 'aws');
  const networks = graph.networks.filter(isAwsVpc);
  const servers = hosts.filter((host) => host.kind === 'server');
  const eksClusters = hosts.filter(
    (host) => host.kind === 'kubernetes-cluster' && host.kubernetes?.distribution === 'eks',
  );
  const route53 = graph.dnsZones.some((zone) => zone.provider === 'route53');
  const guarded = hosts.filter(
    (host) =>
      host.kind === 'server' || host.kind === 'load-balancer' || host.kind === 'managed-database',
  );
  if (guarded.length === 0 && networks.length === 0 && eksClusters.length === 0 && !route53) {
    return null;
  }

  ctx.providers.add('aws');
  const regions = [...new Set(hosts.map((host) => host.region))];
  const region = regions[0] ?? 'us-east-1';
  if (regions.length > 1) {
    ctx.notes.push({
      message: `AWS resources span ${regions.join(', ')}, but a provider block has one region: the generated files use ${region}. Add a provider alias for the others.`,
      at: null,
    });
  }
  const w = new Hcl();
  w.block('provider "aws"', () => {
    w.attrs([['region', tfStr(region)]]);
  });

  const body = new Hcl();
  const usesDefault = { value: false };
  for (const network of networks) {
    body.line();
    writeNetwork(ctx, body, network);
  }
  for (const host of guarded) {
    body.line();
    writeSecurityGroup(ctx, body, host, usesDefault);
    if (placements(ctx, host).length === 0 && host.kind !== 'managed-database') {
      ctx.notes.push({
        message: `${host.name} is not attached to a VPC subnet: Terraform puts it in the default VPC of ${region}. Attach it to a subnet in the editor to manage the network too.`,
        at: hostAt(host.id),
      });
    }
  }
  for (const host of servers) {
    body.line();
    writeInstance(ctx, body, host);
  }
  for (const host of hosts.filter((candidate) => candidate.kind === 'load-balancer')) {
    body.line();
    writeLoadBalancer(ctx, body, host, usesDefault);
  }
  for (const host of hosts.filter((candidate) => candidate.kind === 'managed-database')) {
    body.line();
    writeDatabase(ctx, body, host);
  }
  for (const host of eksClusters) {
    body.line();
    writeEks(ctx, body, host);
  }

  if (servers.length > 0) {
    addVariable(ctx, {
      name: 'ssh_public_key',
      description: 'Public SSH key that is allowed to log in to the servers',
      sensitive: false,
    });
    w.line();
    w.block(tfData('aws_ami', 'ubuntu'), () => {
      w.attrs([
        ['most_recent', 'true'],
        ['owners', tfList([tfStr('099720109477')])],
      ]);
      w.line();
      w.block('filter', () => {
        w.attrs([
          ['name', tfStr('name')],
          [
            'values',
            tfList([tfStr('ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*')]),
          ],
        ]);
      });
    });
    w.line();
    w.block(tfResource('aws_key_pair', 'default'), () => {
      w.attrs([
        ['key_name', tfStr('infra-lab')],
        ['public_key', 'var.ssh_public_key'],
      ]);
    });
  }
  if (usesDefault.value) {
    w.line();
    w.block(tfData('aws_vpc', 'default'), () => {
      w.attrs([['default', 'true']]);
    });
  }
  return mergeBody(w, body);
}

/** The header is written before the body only because the body decides what the header needs; spans of the body shift by the header's length. */
function mergeBody(header: Hcl, body: Hcl): Hcl {
  const offset = header.nextLine - 1;
  const text = body.toString();
  for (const line of text.replace(/\n$/, '').split('\n')) header.line(line);
  for (const span of body.spans) {
    header.spans.push({ ...span, from: span.from + offset, to: span.to + offset });
  }
  return header;
}
