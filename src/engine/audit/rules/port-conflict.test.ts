import { describe, expect, it } from 'vitest';
import { PRODUCTION_ID, findingsOf, productionAndStaging } from '../../testing';
import { portConflict } from './port-conflict';

describe('port-conflict', () => {
  it('flags staging publishing the ports production already holds on a shared server', () => {
    const { graph, host, at, stagingId } = productionAndStaging('same-servers');
    const findings = findingsOf(portConflict, graph);
    expect(findings.map((f) => f.message)).toEqual([
      `staging/caddy can't start on ${host.name}: Bind for 0.0.0.0:80 failed: port is already allocated (taken by production/caddy).`,
      `staging/caddy can't start on ${host.name}: Bind for 0.0.0.0:443 failed: port is already allocated (taken by production/caddy).`,
    ]);
    expect(findings[0]?.at).toEqual([
      { type: 'service', id: at(stagingId, 'caddy').id },
      { type: 'service', id: at(PRODUCTION_ID, 'caddy').id },
    ]);
  });

  it('is quiet when each environment has its own server', () => {
    expect(findingsOf(portConflict, productionAndStaging('new-servers').graph)).toEqual([]);
  });
});
