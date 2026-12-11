import type { AuditFinding, AuditRule } from '../types';
import { internetCells } from './helpers';

const HEALTHCHECK_DOCS = 'https://docs.docker.com/reference/dockerfile/#healthcheck';

export const noHealthcheck: AuditRule = {
  id: 'no-healthcheck',
  severity: 'tip',
  title: 'Internet-facing app without a healthcheck',
  rationale:
    'Without a healthcheck nothing notices a hung process, and traffic keeps flowing to it.',
  docsUrl: HEALTHCHECK_DOCS,
  check(context) {
    const findings: AuditFinding[] = [];
    const seen = new Set<string>();
    for (const { node } of internetCells(context)) {
      if (node.kind !== 'app' || node.healthcheck !== null || seen.has(node.id)) continue;
      seen.add(node.id);
      findings.push({
        ruleId: 'no-healthcheck',
        severity: 'tip',
        message: `${node.name} has no healthcheck: if it hangs, traffic keeps flowing to it.`,
        fix: `Add a healthcheck path to ${node.name} in its Deploy tab.`,
        docsUrl: HEALTHCHECK_DOCS,
        at: [{ type: 'service', id: node.id }],
        trace: null,
      });
    }
    return findings;
  },
};
