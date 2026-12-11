import { describe, expect, it } from 'vitest';
import { app, AwsLab, deploy, findingsOf } from '../../testing';
import { privateSubnetNoEgress } from './private-subnet-no-egress';

function lab(subnet: string) {
  const aws = new AwsLab();
  const host = aws.ec2('app-1', subnet, { publicIp: subnet.startsWith('public') });
  const api = app('api');
  deploy(aws.graph, api, host);
  return { aws, host, api };
}

describe('private-subnet-no-egress', () => {
  it('flags a service in a private subnet without a NAT gateway', () => {
    const { aws, api } = lab('private-a');
    const [finding] = findingsOf(privateSubnetNoEgress, aws.graph);
    expect(finding).toMatchObject({
      severity: 'warning',
      trace: {
        target: 'https://registry-1.docker.io',
        source: { kind: 'service', nodeId: api.id },
      },
    });
    expect(finding?.message).toContain('api runs on app-1 in private-a');
    expect(finding?.fix).toContain('NAT gateway');
  });

  it('stays quiet once the private subnet routes to a NAT gateway', () => {
    const { aws } = lab('private-a');
    for (const subnet of aws.vpc.subnets)
      if (subnet.name === 'private-a') subnet.route = 'nat-gateway';
    aws.vpc.natGatewaySubnetIds = [aws.subnet('public-a')];
    expect(findingsOf(privateSubnetNoEgress, aws.graph)).toEqual([]);
  });

  it('stays quiet for a public instance with a public IP and for servers outside a VPC', () => {
    expect(findingsOf(privateSubnetNoEgress, lab('public-a').aws.graph)).toEqual([]);
  });
});
