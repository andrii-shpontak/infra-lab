import type { InfraGraph } from '../../model/types';
import type { GeneratedFile, GeneratorNote } from '../types';
import { awsFile } from './aws';
import { cloudflareFile } from './cloudflare';
import type { TfContext } from './context';
import { digitaloceanFile } from './digitalocean';
import { dnsFile } from './dns';
import { outputsFile, variablesFile, versionsFile } from './files';
import type { Hcl } from './hcl';
import { hetznerFile } from './hetzner';
import { terraformReadme } from './readme';
import { unmanagedFile } from './unmanaged';

/** The `terraform/` directory, or nothing when the project has no server, cluster or DNS zone to describe. */
export function terraformFiles(graph: InfraGraph, notes: GeneratorNote[]): GeneratedFile[] {
  if (graph.hosts.length === 0 && graph.dnsZones.length === 0) return [];
  const ctx: TfContext = {
    graph,
    notes,
    providers: new Set(),
    variables: new Map(),
    outputs: [],
    valueRefs: new Map(),
  };
  const hcl: { name: string; file: Hcl | null }[] = [
    { name: 'hetzner.tf', file: hetznerFile(ctx) },
    { name: 'digitalocean.tf', file: digitaloceanFile(ctx) },
    { name: 'aws.tf', file: awsFile(ctx) },
    { name: 'cloudflare.tf', file: cloudflareFile(ctx) },
    { name: 'unmanaged.tf', file: unmanagedFile(ctx) },
    // dns.tf reads the references the provider files registered.
    { name: 'dns.tf', file: dnsFile(ctx) },
    { name: 'outputs.tf', file: outputsFile(ctx) },
    { name: 'variables.tf', file: variablesFile(ctx) },
    { name: 'versions.tf', file: versionsFile(ctx) },
  ];
  const present = hcl.flatMap(({ name, file }) => (file === null ? [] : [{ name, file }]));
  if (present.length === 1 && present[0]?.name === 'versions.tf') return [];
  const files: GeneratedFile[] = present.map(({ name, file }) => ({
    path: `terraform/${name}`,
    language: 'terraform',
    content: file.toString(),
    spans: file.spans,
    hostId: null,
    environmentId: null,
  }));
  files.push({
    path: 'terraform/README.md',
    language: 'markdown',
    content: terraformReadme(ctx, [...present.map(({ name }) => name), 'README.md'].sort()),
    spans: [],
    hostId: null,
    environmentId: null,
  });
  return files;
}
