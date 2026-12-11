import type { InfraGraph, InfraNode, Variable } from '../model/types';

/** `HOST` is the Docker name, except for a database on RDS, which clients reach by the instance's DNS endpoint. */
export function builtinVariables(node: InfraNode, graph?: InfraGraph): Variable[] {
  const managed = graph?.hosts.find(
    (host) => host.id === node.placement?.hostId && host.kind === 'managed-database',
  );
  const variables: Variable[] = [
    { key: 'HOST', value: managed?.endpoint ?? node.name, secret: false },
  ];
  const firstListen = node.listen[0];
  if (firstListen) {
    variables.push({ key: 'PORT', value: String(firstListen.port), secret: false });
  }
  return variables;
}
