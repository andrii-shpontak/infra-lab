import {
  generateProject,
  type GeneratorOutput,
  type InfraGraph,
  type LabProject,
} from '../../engine';
import { useLab } from '../../store';

// Same idea as analysis.ts: immer gives a new graph reference only when something changed.
// The project name is part of the README, so it is checked on top of the graph.
const outputs = new WeakMap<InfraGraph, { name: string; output: GeneratorOutput }>();

export function generatedFor(project: LabProject): GeneratorOutput {
  const cached = outputs.get(project.graph);
  if (cached?.name === project.name) return cached.output;
  const output = generateProject(project);
  outputs.set(project.graph, { name: project.name, output });
  return output;
}

export function useGenerated(): GeneratorOutput | null {
  const project = useLab((s) => s.project);
  return project ? generatedFor(project) : null;
}
