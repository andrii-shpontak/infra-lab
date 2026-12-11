import { resolveNodeVariables } from '../../variables/resolve';
import type { AuditFinding, AuditRule } from '../types';
import { VARIABLE_DOCS } from './helpers';

const REFERENCES_DOCS = 'https://docs.railway.com/guides/variables#reference-variables';

export const brokenReference: AuditRule = {
  id: 'broken-reference',
  severity: 'error',
  title: 'Broken variable reference',
  rationale:
    'A ${{...}} reference that points at a missing service or variable stays as literal text in the value, so the app gets garbage.',
  docsUrl: REFERENCES_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    const cycles = new Set<string>();
    for (const node of graph.nodes) {
      for (const resolved of resolveNodeVariables(graph, node.id)) {
        const own = node.variables.find((v) => v.key === resolved.key);
        for (const problem of resolved.problems) {
          const label = `${node.name}.${resolved.key}`;
          if (own === undefined) continue;
          if (problem.kind === 'cycle') {
            const cycleKey = [...new Set(problem.path)].sort().join('|');
            if (!problem.path.includes(label) || cycles.has(cycleKey)) continue;
            cycles.add(cycleKey);
          } else if (!own.value.includes(problem.ref)) {
            continue;
          }
          const inner = problem.ref.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
          let message: string;
          let fix: string;
          if (problem.kind === 'missing-node') {
            message = `${label} references ${inner}, but there is no service with that name.`;
            fix = 'Fix the service name in the reference, or add the service back.';
          } else if (problem.kind === 'missing-key') {
            message = `${label} references ${inner}, which doesn't exist.`;
            fix = 'Fix the variable name in the reference, or add the missing variable.';
          } else {
            message = `${label} is part of a reference cycle: ${problem.path.join(' → ')}.`;
            fix = 'Break the cycle by giving one of the variables a literal value.';
          }
          findings.push({
            ruleId: 'broken-reference',
            severity: 'error',
            message,
            fix,
            docsUrl: problem.kind === 'cycle' ? VARIABLE_DOCS : REFERENCES_DOCS,
            at: [{ type: 'service', id: node.id }],
            trace: null,
          });
        }
      }
    }
    return findings;
  },
};
