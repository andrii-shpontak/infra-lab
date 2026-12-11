import type { TfContext } from './context';

const PROVIDER_LABEL = {
  aws: 'AWS (credentials from the usual AWS_* environment variables or a profile)',
  cloudflare: 'Cloudflare',
  digitalocean: 'DigitalOcean',
  hcloud: 'Hetzner Cloud',
  hetznerdns: 'Hetzner DNS',
} as const;

export function terraformReadme(ctx: TfContext, files: readonly string[]): string {
  const variables = [...ctx.variables.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  const secrets = variables.filter((variable) => variable.sensitive);
  const out: string[] = [
    '# Terraform',
    '',
    'Generated from the project model. It creates the cloud side of the design: servers, networks, firewalls, load balancers, databases, DNS. Read the plan before you apply anything: a real apply creates paid resources.',
    '',
    '## Providers',
    '',
    ...[...ctx.providers].sort().map((name) => `- ${PROVIDER_LABEL[name]}`),
    '',
    '## Files',
    '',
    ...files.map((file) => `- \`${file}\``),
    '',
    '## Run it',
    '',
    '```sh',
    'terraform init',
    'terraform plan',
    'terraform apply',
    '```',
    '',
  ];
  if (variables.length > 0) {
    out.push(
      '## Variables',
      '',
      'No values are stored in the files. Pass them with `-var`, a `terraform.tfvars` file that stays out of git, or `TF_VAR_<name>` environment variables.',
      '',
      ...variables.map(
        (variable) =>
          `- \`${variable.name}\`${variable.sensitive ? ' (sensitive)' : ''}: ${variable.description}`,
      ),
      '',
    );
    if (secrets.length > 0) {
      out.push(
        'Sensitive variables are hidden from plan output, but Terraform still writes them into the state file: keep the state private.',
        '',
      );
    }
  }
  out.push(
    '## Not covered',
    '',
    '- What runs on the servers. Terraform only creates the machines: Docker, the compose projects (`servers/*/docker-compose.yml`), ufw and the proxy configs are done by the other generated files. A fresh Ubuntu image has no Docker.',
    '- Public IP addresses are chosen by the provider. The documentation addresses in the editor are replaced by references to the real resources wherever a DNS record uses them.',
    '- WireGuard networks, home servers and k3s clusters: Terraform cannot create them. They appear as comments in `unmanaged.tf` when the project has any.',
    '- Cloudflare WAF and cache rules, and Cloudflare Tunnels: see `dns/<domain>/cloudflare.md`.',
    '- Kubernetes workloads: see `k8s/`. EKS node groups are not generated.',
    '- Machine sizes are the smallest provider size that covers the model (CPU and memory): check them with the provider before applying.',
    '- Remote state: add a `backend` block to `versions.tf` before you share this with anyone else.',
    '',
  );
  return out.join('\n');
}
