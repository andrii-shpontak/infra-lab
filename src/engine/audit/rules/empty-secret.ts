import { nodeLabel } from '../../environments/helpers';
import type { AuditFinding, AuditRule } from '../types';
import { VARIABLE_DOCS } from './helpers';

export const emptySecret: AuditRule = {
  id: 'empty-secret',
  severity: 'warning',
  title: 'Secret without a value',
  rationale:
    "A secret variable with an empty value is what a copied or promoted service carries: secrets aren't copied between environments, so the service starts without its credentials.",
  docsUrl: VARIABLE_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      for (const variable of node.variables) {
        if (!variable.secret || variable.value !== '') continue;
        findings.push({
          ruleId: 'empty-secret',
          severity: 'warning',
          message: `${nodeLabel(graph, node)}.${variable.key} is empty.`,
          fix: `Set a value in ${nodeLabel(graph, node)}'s Variables tab.`,
          docsUrl: VARIABLE_DOCS,
          at: [{ type: 'service', id: node.id }],
          trace: null,
        });
      }
    }
    return findings;
  },
};
