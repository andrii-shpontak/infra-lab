import { securityGroupHost } from '../net/securityGroup';
import type { AlbListener, Host, InfraGraph, PrivateNetwork, Subnet } from '../model/types';
import { AWS_DOCS } from '../net/docs';
import { envPrefix } from './groups';

const shellVar = (prefix: string, name: string): string => `${prefix}_${envPrefix(name)}`;

const ROUTE_TEXT: Record<Subnet['route'], string> = {
  'internet-gateway': '0.0.0.0/0 → internet gateway (public subnet)',
  'nat-gateway': '0.0.0.0/0 → NAT gateway (private subnet with outbound access)',
  none: 'local route only (private subnet, no internet at all)',
};

const portText = (from: number, to: number): string =>
  from === to ? String(from) : `${String(from)}-${String(to)}`;

function hostsIn(graph: InfraGraph, network: PrivateNetwork, kind: Host['kind']): Host[] {
  return graph.hosts.filter(
    (host) => host.kind === kind && host.interfaces.some((iface) => iface.networkId === network.id),
  );
}

function securityGroupLines(
  host: Host,
  groupVar: string,
  vpcVar: string,
  graph: InfraGraph,
): string[] {
  const out = [
    `${groupVar}=$(aws ec2 create-security-group --group-name ${host.name} --description "Security group of ${host.name}" --vpc-id "$${vpcVar}" --query GroupId --output text)`,
  ];
  for (const rule of host.cloudFirewall.inbound) {
    const group = securityGroupHost(rule.source);
    const source =
      group === null ? `--cidr ${rule.source}` : `--source-group "$${shellVar('SG', group)}"`;
    if (group !== null && !graph.hosts.some((other) => other.name === group)) {
      out.push(`# ${rule.description}: sg:${group} names a server that no longer exists`);
      continue;
    }
    out.push(
      `aws ec2 authorize-security-group-ingress --group-id "$${groupVar}" --protocol ${rule.protocol} --port ${portText(rule.ports.from, rule.ports.to)} ${source}`,
    );
  }
  return out;
}

function listenerLines(
  alb: Host,
  listener: AlbListener,
  graph: InfraGraph,
  vpcVar: string,
): string[] {
  const out: string[] = [];
  const albVar = shellVar('ALB', alb.name);
  const protocol = listener.protocol.toUpperCase();
  if (listener.redirectToHttps) {
    out.push(
      `aws elbv2 create-listener --load-balancer-arn "$${albVar}" --protocol HTTP --port ${String(listener.port)} --default-actions 'Type=redirect,RedirectConfig={Protocol=HTTPS,Port=443,StatusCode=HTTP_301}'`,
    );
    return out;
  }
  const groupVar = `TG_${envPrefix(alb.name)}_${String(listener.port)}`;
  const [firstTarget] = listener.targets;
  out.push(
    `${groupVar}=$(aws elbv2 create-target-group --name ${alb.name}-${String(listener.port)} --protocol HTTP --port ${String(firstTarget?.port ?? 80)} --vpc-id "$${vpcVar}" --target-type instance --health-check-path ${listener.healthCheckPath} --query 'TargetGroups[0].TargetGroupArn' --output text)`,
  );
  for (const target of listener.targets) {
    const host = graph.hosts.find((candidate) => candidate.id === target.hostId);
    if (host === undefined) continue;
    out.push(
      `aws elbv2 register-targets --target-group-arn "$${groupVar}" --targets Id="$${shellVar('INSTANCE', host.name)}",Port=${String(target.port)}`,
    );
  }
  const certificate =
    listener.protocol === 'https'
      ? ` --certificates CertificateArn="$CERTIFICATE_ARN"${listener.certificateDomain === null ? '' : ''}`
      : '';
  out.push(
    `aws elbv2 create-listener --load-balancer-arn "$${albVar}" --protocol ${protocol} --port ${String(listener.port)}${certificate} --default-actions Type=forward,TargetGroupArn="$${groupVar}"`,
  );
  return out;
}

/** `aws/<vpc>.md`: what the VPC consists of, and the AWS CLI calls that build it. A reference, not a script to run blindly. */
export function awsVpcDoc(graph: InfraGraph, network: PrivateNetwork): string {
  const out: string[] = [];
  const vpcVar = 'VPC_ID';
  const subnetVar = (subnet: Subnet): string => shellVar('SUBNET', subnet.name);
  const enis = (host: Host): Subnet[] =>
    network.subnets.filter((subnet) =>
      host.interfaces.some((iface) => iface.subnetId === subnet.id),
    );

  out.push(`# AWS: ${network.name} (${network.cidr})`, '');
  out.push(
    'A reference for the console and the AWS CLI, generated from the model. Check it against what already exists in your account before running anything.',
    '',
  );
  out.push('## VPC and subnets', '', `Docs: ${AWS_DOCS.vpc}`, '');
  out.push('| Subnet | CIDR | Zone | Route table default route |', '| --- | --- | --- | --- |');
  for (const subnet of network.subnets) {
    out.push(
      `| ${subnet.name} | ${subnet.cidr} | ${subnet.availabilityZone} | ${ROUTE_TEXT[subnet.route]} |`,
    );
  }
  out.push(
    '',
    `A subnet is "public" only because its route table sends 0.0.0.0/0 to an internet gateway. Internet gateway: ${network.internetGateway ? 'attached' : 'not attached'}. NAT gateways: ${network.natGatewaySubnetIds.length === 0 ? 'none' : network.natGatewaySubnetIds.map((id) => network.subnets.find((subnet) => subnet.id === id)?.name ?? id).join(', ')}.`,
    '',
  );

  out.push('## Commands', '', '```sh', 'set -eu', '');
  out.push(
    `${vpcVar}=$(aws ec2 create-vpc --cidr-block ${network.cidr} --query Vpc.VpcId --output text)`,
  );
  for (const subnet of network.subnets) {
    out.push(
      `${subnetVar(subnet)}=$(aws ec2 create-subnet --vpc-id "$${vpcVar}" --cidr-block ${subnet.cidr} --availability-zone ${subnet.availabilityZone} --query Subnet.SubnetId --output text)`,
    );
  }
  const publicSubnets = network.subnets.filter((subnet) => subnet.route === 'internet-gateway');
  const natSubnets = network.subnets.filter((subnet) =>
    network.natGatewaySubnetIds.includes(subnet.id),
  );
  const natRouted = network.subnets.filter((subnet) => subnet.route === 'nat-gateway');
  if (network.internetGateway) {
    out.push(
      '',
      'IGW_ID=$(aws ec2 create-internet-gateway --query InternetGateway.InternetGatewayId --output text)',
      `aws ec2 attach-internet-gateway --vpc-id "$${vpcVar}" --internet-gateway-id "$IGW_ID"`,
    );
  }
  if (publicSubnets.length > 0 && network.internetGateway) {
    out.push(
      '',
      `PUBLIC_ROUTE_TABLE=$(aws ec2 create-route-table --vpc-id "$${vpcVar}" --query RouteTable.RouteTableId --output text)`,
      'aws ec2 create-route --route-table-id "$PUBLIC_ROUTE_TABLE" --destination-cidr-block 0.0.0.0/0 --gateway-id "$IGW_ID"',
    );
    for (const subnet of publicSubnets) {
      out.push(
        `aws ec2 associate-route-table --route-table-id "$PUBLIC_ROUTE_TABLE" --subnet-id "$${subnetVar(subnet)}"`,
      );
    }
  }
  for (const subnet of natSubnets) {
    const natVar = shellVar('NAT', subnet.name);
    out.push(
      '',
      `EIP_${envPrefix(subnet.name)}=$(aws ec2 allocate-address --domain vpc --query AllocationId --output text)`,
      `${natVar}=$(aws ec2 create-nat-gateway --subnet-id "$${subnetVar(subnet)}" --allocation-id "$EIP_${envPrefix(subnet.name)}" --query NatGateway.NatGatewayId --output text)`,
      `aws ec2 wait nat-gateway-available --nat-gateway-ids "$${natVar}"`,
    );
  }
  const [nat] = natSubnets;
  if (natRouted.length > 0 && nat !== undefined) {
    out.push(
      '',
      `PRIVATE_ROUTE_TABLE=$(aws ec2 create-route-table --vpc-id "$${vpcVar}" --query RouteTable.RouteTableId --output text)`,
      `aws ec2 create-route --route-table-id "$PRIVATE_ROUTE_TABLE" --destination-cidr-block 0.0.0.0/0 --nat-gateway-id "$${shellVar('NAT', nat.name)}"`,
    );
    for (const subnet of natRouted) {
      out.push(
        `aws ec2 associate-route-table --route-table-id "$PRIVATE_ROUTE_TABLE" --subnet-id "$${subnetVar(subnet)}"`,
      );
    }
  }

  const members = graph.hosts.filter((host) =>
    host.interfaces.some((iface) => iface.networkId === network.id),
  );
  // Referenced groups first: `source-group` needs the group it names to exist.
  const ordered = [...members].sort((a, b) => {
    const refs = (host: Host): number =>
      host.cloudFirewall.inbound.filter((rule) => securityGroupHost(rule.source) !== null).length;
    return refs(a) - refs(b);
  });
  for (const host of ordered) {
    out.push('', `# Security group of ${host.name}`);
    out.push(...securityGroupLines(host, shellVar('SG', host.name), vpcVar, graph));
  }

  for (const alb of hostsIn(graph, network, 'load-balancer')) {
    const albVar = shellVar('ALB', alb.name);
    const subnets = enis(alb);
    out.push(
      '',
      `# ${alb.name}: ${alb.endpoint ?? ''}`,
      '# Set CERTIFICATE_ARN to an ACM certificate for the HTTPS listeners, and INSTANCE_<server> to the instance ids.',
      `${albVar}=$(aws elbv2 create-load-balancer --name ${alb.name} --type application --scheme internet-facing --subnets ${subnets.map((subnet) => `"$${subnetVar(subnet)}"`).join(' ')} --security-groups "$${shellVar('SG', alb.name)}" --query 'LoadBalancers[0].LoadBalancerArn' --output text)`,
    );
    for (const listener of alb.listeners) out.push(...listenerLines(alb, listener, graph, vpcVar));
  }

  for (const rds of hostsIn(graph, network, 'managed-database')) {
    const database = graph.nodes.find((node) => node.placement?.hostId === rds.id);
    const subnets = enis(rds);
    const engine = database?.kind === 'database' ? database.engine : 'postgres';
    const cliEngine = engine === 'mongo' ? 'docdb' : engine;
    const version = database?.kind === 'database' ? database.version : '17';
    const user = database?.variables.find((variable) => /_USER$|USERNAME$/.test(variable.key));
    out.push(
      '',
      `# ${rds.name}: ${rds.endpoint ?? ''} (publicly accessible: ${rds.publiclyAccessible ? 'yes' : 'no'})`,
      '# Set DB_PASSWORD first; the endpoint is printed by describe-db-instances once the instance is available.',
      `aws rds create-db-subnet-group --db-subnet-group-name ${rds.name} --db-subnet-group-description "Subnets of ${rds.name}" --subnet-ids ${subnets.map((subnet) => `"$${subnetVar(subnet)}"`).join(' ')}`,
      `aws rds create-db-instance --db-instance-identifier ${rds.name} --db-instance-class db.t3.medium --engine ${cliEngine} --engine-version ${version} --master-username ${user?.value ?? 'app'} --master-user-password "$DB_PASSWORD" --allocated-storage 20 --db-subnet-group-name ${rds.name} --vpc-security-group-ids "$${shellVar('SG', rds.name)}" ${rds.publiclyAccessible ? '--publicly-accessible' : '--no-publicly-accessible'}`,
    );
  }
  out.push('```', '');

  const albs = hostsIn(graph, network, 'load-balancer');
  if (albs.length > 0) {
    out.push('## Load balancers', '', `Docs: ${AWS_DOCS.alb}`, '');
    for (const alb of albs) {
      out.push(`### ${alb.name}`, '', `DNS name: \`${alb.endpoint ?? ''}\``, '');
      for (const listener of alb.listeners) {
        const targets = listener.targets
          .map((target) => {
            const host = graph.hosts.find((candidate) => candidate.id === target.hostId);
            return `${host?.name ?? 'unknown'}:${String(target.port)}`;
          })
          .join(', ');
        const action = listener.redirectToHttps
          ? 'redirects to HTTPS (301)'
          : `forwards to ${targets === '' ? 'an empty target group (503)' : targets}, health check ${listener.healthCheckPath}`;
        const certificate =
          listener.protocol === 'https'
            ? `, certificate ${listener.certificateDomain ?? 'missing'}`
            : '';
        out.push(
          `- ${listener.protocol.toUpperCase()} :${String(listener.port)}${certificate}: ${action}`,
        );
      }
      out.push('');
    }
  }
  const databases = hostsIn(graph, network, 'managed-database');
  if (databases.length > 0) {
    out.push(
      '## Managed databases',
      '',
      `Docs: ${AWS_DOCS.rdsVpc}`,
      '',
      'RDS runs the database engine for you. There is no SSH, no Docker and no ufw: the services on it are not in any compose file, and clients connect to the endpoint name.',
      '',
    );
    for (const rds of databases) {
      const placed = graph.nodes.find((node) => node.placement?.hostId === rds.id);
      out.push(
        `- ${rds.name}: \`${rds.endpoint ?? ''}\`${placed === undefined ? '' : ` runs ${placed.name}`}; ${rds.publiclyAccessible ? 'publicly accessible' : 'reachable only from inside the VPC'}`,
      );
    }
    out.push('');
  }
  return out.join('\n');
}
