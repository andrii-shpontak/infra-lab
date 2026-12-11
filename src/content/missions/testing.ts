import { createCounterRandom } from '../../engine/counterRandom';
import type { Random } from '../../engine/random';
import { evaluateMission } from '../../engine/missions/evaluate';
import type { Mission, MissionProgress } from '../../engine/missions/types';
import type { Host, InfraNode, LabProject } from '../../engine/model/types';

export const buildMission = (mission: Mission): LabProject =>
  mission.build(createCounterRandom(), new Date('2026-01-01T00:00:00Z'));

export function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} expected`);
  return value;
}

export function service(project: LabProject, name: string, environment?: string): InfraNode {
  const { graph } = project;
  return need(
    graph.nodes.find(
      (node) =>
        node.name === name &&
        (environment === undefined ||
          graph.environments.find((e) => e.id === node.environmentId)?.name === environment),
    ),
    name,
  );
}

export const server = (project: LabProject, name: string): Host =>
  need(
    project.graph.hosts.find((host) => host.name === name),
    name,
  );

export const progressOf = (mission: Mission, project: LabProject): MissionProgress =>
  evaluateMission(mission, project.graph);

export function doneGoals(mission: Mission, project: LabProject): string[] {
  return progressOf(mission, project)
    .goals.filter((goal) => goal.done)
    .map((goal) => goal.id);
}

export function openPort(
  host: Host,
  port: number,
  layer: 'cloudFirewall' | 'hostFirewall' = 'cloudFirewall',
): void {
  host[layer].inbound.push({
    id: `rule-${String(port)}-${String(host[layer].inbound.length)}`,
    ports: { from: port, to: port },
    protocol: 'tcp',
    source: '0.0.0.0/0',
    description: 'test',
  });
}

export function closePort(
  host: Host,
  port: number,
  layer: 'cloudFirewall' | 'hostFirewall' = 'cloudFirewall',
): void {
  host[layer].inbound = host[layer].inbound.filter(
    (rule) => !(rule.ports.from <= port && port <= rule.ports.to),
  );
}

const learnerIds = createCounterRandom();

/** A Random for edits made after `build`, with ids that cannot collide with the mission's own. */
export function learnerRandom(): Random {
  return { id: () => `learner-${learnerIds.id()}`, secret: (length) => learnerIds.secret(length) };
}
