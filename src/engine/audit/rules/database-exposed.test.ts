import { describe, expect, it } from 'vitest';
import { database, deploy, findingsOf, first, graphWithHosts, pub } from '../../testing';
import { databaseExposed } from './database-exposed';

describe('database-exposed', () => {
  it('flags a database published on 0.0.0.0', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(graph, database('postgres'), first(hosts), [pub(5432)]);
    const [finding] = findingsOf(databaseExposed, graph);
    expect(finding).toMatchObject({
      severity: 'error',
      message: 'postgres on hetzner is reachable from the whole internet at 203.0.113.2:5432.',
      trace: { target: 'tcp://203.0.113.2:5432' },
    });
  });

  it('stays quiet when the database is published on 127.0.0.1 or not at all', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(graph, database('postgres'), first(hosts), [pub(5432, 5432, '127.0.0.1')]);
    expect(findingsOf(databaseExposed, graph)).toEqual([]);
    deploy(graph, database('redis', 'redis'), first(hosts));
    expect(findingsOf(databaseExposed, graph)).toEqual([]);
  });
});
