import { describe, expect, it } from 'vitest';
import { createManagedDatabase } from '../../graph/factories';
import { AwsLab, findingsOf } from '../../testing';
import { rdsPublic } from './rds-public';

describe('rds-public', () => {
  it('is an error for a publicly accessible RDS instance, even behind a closed security group', () => {
    const lab = new AwsLab();
    const rds = createManagedDatabase(lab.graph, lab.random);
    rds.publiclyAccessible = true;
    lab.graph.hosts.push(rds);
    const [finding] = findingsOf(rdsPublic, lab.graph);
    expect(finding).toMatchObject({ severity: 'error', at: [{ type: 'host', id: rds.id }] });
    expect(finding?.message).toContain(`${rds.name} is publicly accessible`);
  });

  it('stays quiet for a private instance and for plain servers', () => {
    const lab = new AwsLab();
    lab.graph.hosts.push(createManagedDatabase(lab.graph, lab.random));
    lab.ec2('app-1', 'public-a');
    expect(findingsOf(rdsPublic, lab.graph)).toEqual([]);
  });
});
