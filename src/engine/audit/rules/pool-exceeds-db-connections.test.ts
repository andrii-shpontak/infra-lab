import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../counterRandom';
import { connect } from '../../graph/operations';
import { app, database, deploy, findingsOf, first, graphWithHosts } from '../../testing';
import { poolExceedsDbConnections } from './pool-exceeds-db-connections';

function setup() {
  const { graph, hosts } = graphWithHosts('hetzner');
  const api = app('api');
  const db = database('db');
  deploy(graph, api, first(hosts));
  deploy(graph, db, first(hosts));
  const wired = connect(graph, api.id, db.id, createCounterRandom());
  if (!wired.ok) throw new Error(wired.reason);
  return { graph, api, db };
}

describe('pool-exceeds-db-connections', () => {
  it('flags replicas x pool above max_connections', () => {
    const { graph, api } = setup();
    api.replicas = 11;
    const [finding, ...rest] = findingsOf(poolExceedsDbConnections, graph);
    expect(rest).toEqual([]);
    expect(finding?.severity).toBe('error');
    expect(finding?.message).toContain('db allows 100 connections, but its clients can open 110');
  });

  it('counts the autoscaling maximum', () => {
    const { graph, api } = setup();
    api.autoscaling = { min: 1, max: 12, targetCpuPercent: 70 };
    expect(findingsOf(poolExceedsDbConnections, graph)).toHaveLength(1);
  });

  it('sums every client of the database', () => {
    const { graph, db } = setup();
    const worker = app('worker');
    worker.replicas = 5;
    deploy(graph, worker, first(graph.hosts));
    const wired = connect(graph, worker.id, db.id, createCounterRandom());
    if (!wired.ok) throw new Error(wired.reason);
    expect(findingsOf(poolExceedsDbConnections, graph)).toEqual([]);
    worker.replicas = 10;
    expect(findingsOf(poolExceedsDbConnections, graph)[0]?.message).toContain('110');
  });

  it('stays quiet within the limit', () => {
    const { graph, api } = setup();
    api.replicas = 10;
    expect(findingsOf(poolExceedsDbConnections, graph)).toEqual([]);
  });
});
