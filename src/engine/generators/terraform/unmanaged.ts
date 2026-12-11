import type { Host } from '../../model/types';
import { hostAt, type TfContext } from './context';
import { Hcl } from './hcl';

const DISTRIBUTION_TEXT: Record<string, string> = {
  k3s: 'k3s is not a managed service, so Terraform has no resource for it: create servers for the nodes and install k3s on them (https://docs.k3s.io/quick-start)',
  gke: 'GKE is a Google Cloud service and this generator has no Google provider: create the cluster with google_container_cluster',
  aks: 'AKS is an Azure service and this generator has no Azure provider: create the cluster with azurerm_kubernetes_cluster',
};

/** Hosts that Terraform cannot or should not manage are kept as comments so the file still tells the whole story. */
export function unmanagedFile(ctx: TfContext): Hcl | null {
  const { hosts } = ctx.graph;
  const homes = hosts.filter((host) => host.provider === 'home');
  const clusters = hosts.filter(
    (host) =>
      host.kind === 'kubernetes-cluster' &&
      host.kubernetes !== null &&
      DISTRIBUTION_TEXT[host.kubernetes.distribution] !== undefined,
  );
  if (homes.length === 0 && clusters.length === 0) return null;
  const w = new Hcl();
  const section = (host: Host, lines: string[]): void => {
    w.gap();
    w.span(hostAt(host.id), () => {
      for (const line of lines) w.comment(line);
    });
  };
  for (const host of homes) {
    if (host.kind === 'kubernetes-cluster') continue;
    section(host, [
      `${host.name} is a home server: Terraform does not manage it.`,
      'Set it up by hand (docker, ufw, WireGuard) and use the generated compose and ufw files.',
    ]);
    ctx.notes.push({
      message: `${host.name} is a home server: Terraform does not manage it, so it has no resources in terraform/.`,
      at: hostAt(host.id),
    });
  }
  for (const host of clusters) {
    const text = DISTRIBUTION_TEXT[host.kubernetes?.distribution ?? ''] ?? '';
    section(host, [`${host.name}: ${text}.`]);
    ctx.notes.push({
      message: `${host.name}: ${text}.`,
      at: hostAt(host.id),
    });
  }
  return w;
}
