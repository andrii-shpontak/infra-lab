import { SECRET_KEY_PATTERN } from '../../variables/secretKey';
import { parseReferences } from '../../variables/references';
import type { AuditFinding, AuditRule } from '../types';
import { VARIABLE_DOCS } from './helpers';

export const plainSecret: AuditRule = {
  id: 'plain-secret',
  severity: 'warning',
  title: 'Secret not marked secret',
  rationale:
    'Variables that look like credentials should be marked secret so they are masked in the UI and never exported or shared by accident.',
  docsUrl: VARIABLE_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      for (const variable of node.variables) {
        if (
          variable.secret ||
          variable.value === '' ||
          !SECRET_KEY_PATTERN.test(variable.key) ||
          parseReferences(variable.value).length > 0
        ) {
          continue;
        }
        findings.push({
          ruleId: 'plain-secret',
          severity: 'warning',
          message: `${node.name}.${variable.key} looks like a secret but isn't marked secret.`,
          fix: `Mark ${variable.key} as secret in ${node.name}'s Variables tab.`,
          docsUrl: VARIABLE_DOCS,
          at: [{ type: 'service', id: node.id }],
          trace: null,
        });
      }
    }
    return findings;
  },
};
