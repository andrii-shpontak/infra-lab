import { TIER_RANK, nodeLabel } from '../../environments/helpers';
import { parseReferences } from '../../variables/references';
import type { AuditFinding, AuditRule } from '../types';
import { VARIABLE_DOCS } from './helpers';

export const sharedSecret: AuditRule = {
  id: 'shared-secret',
  severity: 'warning',
  title: 'Secret shared between environments',
  rationale:
    'The same secret value in two environments means a leak from the less protected one (usually staging or development) unlocks the other. Each environment should have its own.',
  docsUrl: VARIABLE_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    const envIndex = (environmentId: string): number =>
      graph.environments.findIndex((environment) => environment.id === environmentId);
    const rank = (environmentId: string): number => {
      const environment = graph.environments[envIndex(environmentId)];
      return environment === undefined ? 0 : TIER_RANK[environment.tier];
    };

    const secrets = graph.nodes.flatMap((node) =>
      node.variables
        .filter(
          (variable) =>
            variable.secret &&
            variable.value !== '' &&
            parseReferences(variable.value).length === 0,
        )
        .map((variable) => ({ node, variable })),
    );
    for (const [index, a] of secrets.entries()) {
      for (const b of secrets.slice(index + 1)) {
        if (
          a.node.environmentId === b.node.environmentId ||
          a.variable.value !== b.variable.value
        ) {
          continue;
        }
        const aIsLess =
          rank(a.node.environmentId) !== rank(b.node.environmentId)
            ? rank(a.node.environmentId) < rank(b.node.environmentId)
            : envIndex(a.node.environmentId) > envIndex(b.node.environmentId);
        const [lesser, other] = aIsLess ? [a, b] : [b, a];
        findings.push({
          ruleId: 'shared-secret',
          severity: 'warning',
          message: `${nodeLabel(graph, lesser.node)}.${lesser.variable.key} has the same value as ${nodeLabel(graph, other.node)}.${other.variable.key}. A leak from ${envName(graph, lesser.node.environmentId)} unlocks ${envName(graph, other.node.environmentId)}.`,
          fix: `Generate a new value for ${lesser.variable.key} in ${nodeLabel(graph, lesser.node)}'s Variables tab.`,
          docsUrl: VARIABLE_DOCS,
          at: [
            { type: 'service', id: lesser.node.id },
            { type: 'service', id: other.node.id },
          ],
          trace: null,
        });
      }
    }
    return findings;
  },
};

function envName(graph: { environments: { id: string; name: string }[] }, id: string): string {
  return graph.environments.find((environment) => environment.id === id)?.name ?? id;
}
