import { useOptionsStore, useReactFlow } from '@xyflow/react';
import {
  Boxes,
  Box,
  Cloud,
  Database,
  Globe,
  Network,
  Scale,
  Server,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import type { DnsProvider, HostProvider, KubernetesCluster, NewNodeSpec } from '../engine';
import { labStore, useLab } from '../store';

const CARD_WIDTH = 220;
const CARD_HEIGHT = 84;

interface Entry {
  label: string;
  icon: LucideIcon;
  spec: NewNodeSpec;
}

interface TopologyEntry {
  label: string;
  icon: LucideIcon;
  run: () => void;
}

const add = () => labStore.getState();

const hostEntry = (label: string, provider: HostProvider): TopologyEntry => ({
  label,
  icon: Server,
  run: () => {
    add().addHost(provider);
  },
});

const dnsEntry = (label: string, provider: DnsProvider): TopologyEntry => ({
  label,
  icon: Globe,
  run: () => {
    add().addDnsZone(provider);
  },
});

const DISTRIBUTIONS: { label: string; value: KubernetesCluster['distribution'] }[] = [
  { label: 'EKS', value: 'eks' },
  { label: 'GKE', value: 'gke' },
  { label: 'AKS', value: 'aks' },
  { label: 'k3s', value: 'k3s' },
  { label: 'DOKS', value: 'doks' },
];

const entryClass =
  'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-white/80 hover:bg-white/5 disabled:opacity-40 max-md:py-2.5';

function ClusterEntry({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        className={entryClass}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <Boxes className="size-4 text-violet-300" />
        Kubernetes cluster
      </button>
      {open && (
        <div className="ml-6 flex flex-wrap gap-1 py-1">
          {DISTRIBUTIONS.map((distribution) => (
            <button
              key={distribution.value}
              type="button"
              disabled={disabled}
              className="rounded border border-white/10 px-2 py-0.5 text-xs text-white/75 hover:bg-white/5 disabled:opacity-40"
              onClick={() => {
                add().addCluster(distribution.value);
                setOpen(false);
              }}
            >
              {distribution.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const TOPOLOGY_GROUPS: { title: string; entries: TopologyEntry[] }[] = [
  {
    title: 'Servers',
    entries: [
      hostEntry('AWS EC2', 'aws'),
      {
        label: 'AWS ALB',
        icon: Scale,
        run: () => {
          add().addManagedHost('load-balancer');
        },
      },
      {
        label: 'AWS RDS',
        icon: Database,
        run: () => {
          add().addManagedHost('managed-database');
        },
      },
      hostEntry('Hetzner Cloud', 'hetzner'),
      hostEntry('DigitalOcean Droplet', 'digitalocean'),
      hostEntry('Home server', 'home'),
    ],
  },
  {
    title: 'Networks',
    entries: [
      {
        label: 'AWS VPC',
        icon: Network,
        run: () => {
          add().addPrivateNetwork('vpc', 'aws');
        },
      },
      {
        label: 'Hetzner network',
        icon: Network,
        run: () => {
          add().addPrivateNetwork('vpc', 'hetzner');
        },
      },
      {
        label: 'DigitalOcean VPC',
        icon: Network,
        run: () => {
          add().addPrivateNetwork('vpc', 'digitalocean');
        },
      },
      {
        label: 'WireGuard',
        icon: Network,
        run: () => {
          add().addPrivateNetwork('wireguard', null);
        },
      },
    ],
  },
  {
    title: 'DNS',
    entries: [
      dnsEntry('Cloudflare', 'cloudflare'),
      dnsEntry('Route 53', 'route53'),
      dnsEntry('Hetzner DNS', 'hetzner-dns'),
    ],
  },
];

const GROUPS: { title: string; entries: Entry[] }[] = [
  { title: 'Service', entries: [{ label: 'App service', icon: Box, spec: { kind: 'app' } }] },
  {
    title: 'Database',
    entries: [
      { label: 'Postgres', icon: Database, spec: { kind: 'database', engine: 'postgres' } },
      { label: 'MySQL', icon: Database, spec: { kind: 'database', engine: 'mysql' } },
      { label: 'Redis', icon: Zap, spec: { kind: 'database', engine: 'redis' } },
      { label: 'MongoDB', icon: Database, spec: { kind: 'database', engine: 'mongo' } },
    ],
  },
  {
    title: 'Proxy',
    entries: [
      { label: 'Caddy', icon: Network, spec: { kind: 'proxy', engine: 'caddy' } },
      { label: 'nginx', icon: Network, spec: { kind: 'proxy', engine: 'nginx' } },
      { label: 'Traefik', icon: Network, spec: { kind: 'proxy', engine: 'traefik' } },
      { label: 'Cloudflare Tunnel', icon: Cloud, spec: { kind: 'proxy', engine: 'cloudflared' } },
      { label: 'Ingress', icon: Network, spec: { kind: 'proxy', engine: 'ingress' } },
    ],
  },
];

export function AddPanel({ onClose }: { onClose?: () => void }) {
  const flow = useReactFlow();
  const dom = useOptionsStore((s) => s.domNode);
  const hasProject = useLab((s) => s.project !== null);
  const view = useLab((s) => s.view);

  const addService = (spec: NewNodeSpec): void => {
    if (view === 'topology') {
      // The service lands unplaced; its Services-view position only needs to be free.
      const layout = labStore.getState().project?.layout ?? {};
      const lowest = Math.max(0, ...Object.values(layout).map((p) => p.y + CARD_HEIGHT));
      labStore.getState().addNode(spec, { x: 0, y: lowest + 32 });
      return;
    }
    const rect = dom?.getBoundingClientRect();
    const center = rect
      ? flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
      : { x: 200, y: 200 };
    labStore
      .getState()
      .addNode(spec, { x: center.x - CARD_WIDTH / 2, y: center.y - CARD_HEIGHT / 2 });
  };

  return (
    <aside
      // Keeps focus (and the scroll position) in place when an entry is clicked.
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('button:not([aria-expanded])')
        ) {
          onClose?.();
        }
      }}
      className="shrink-0 space-y-5 overflow-y-auto border-white/10 bg-[#11111a] p-3 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-30 max-md:max-h-[70dvh] max-md:rounded-t-xl max-md:border-t md:w-[200px] md:border-r"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-white/40">Add</h2>
        <button
          type="button"
          aria-label="Close add panel"
          className="flex size-10 items-center justify-center rounded-md text-white/60 hover:bg-white/10 md:hidden"
        >
          <X className="size-5" />
        </button>
      </div>
      {view === 'topology' &&
        TOPOLOGY_GROUPS.map((group) => (
          <section key={group.title} className="space-y-1">
            <h3 className="px-1 text-xs text-white/40">{group.title}</h3>
            {group.title === 'Servers' && <ClusterEntry disabled={!hasProject} />}
            {group.entries.map((entry) => (
              <button
                key={entry.label}
                type="button"
                disabled={!hasProject}
                className={entryClass}
                onClick={entry.run}
              >
                <entry.icon className="size-4 text-violet-300" />
                {entry.label}
              </button>
            ))}
          </section>
        ))}
      {GROUPS.map((group) => (
        <section key={group.title} className="space-y-1">
          <h3 className="px-1 text-xs text-white/40">{group.title}</h3>
          {group.entries.map((entry) => (
            <button
              key={entry.label}
              type="button"
              disabled={!hasProject}
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-white/80 hover:bg-white/5 disabled:opacity-40 max-md:py-2.5"
              onClick={() => {
                addService(entry.spec);
              }}
            >
              <entry.icon className="size-4 text-violet-300" />
              {entry.label}
            </button>
          ))}
        </section>
      ))}
    </aside>
  );
}
