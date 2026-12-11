import type { ResolveProblem } from '../engine';

export function describeProblem(problem: ResolveProblem): string {
  switch (problem.kind) {
    case 'missing-node':
      return `${problem.ref}: no service with that name exists.`;
    case 'missing-key':
      return `${problem.ref}: that service has no such variable.`;
    case 'cycle':
      return `Circular reference: ${problem.path.join(' -> ')}.`;
  }
}
