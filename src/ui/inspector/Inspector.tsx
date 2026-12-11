import { useLab } from '../../store';
import { environmentOf, isCluster } from '../../engine';
import { EnvChip } from '../environments/EnvChip';
import { ClusterInspector } from './ClusterInspector';
import { DeployTab } from './DeployTab';
import { EdgeInspector } from './EdgeInspector';
import { DnsZoneInspector } from './DnsZoneInspector';
import { HostInspector } from './HostInspector';
import { InspectorShell } from './InspectorShell';
import { ManagedHostInspector } from './ManagedHostInspector';
import { NetworkInspector } from './NetworkInspector';
import { NetworkingTab } from './NetworkingTab';
import { SettingsTab } from './SettingsTab';
import { SqlTab } from './SqlTab';
import { VariablesTab } from './VariablesTab';

export function Inspector() {
  const selection = useLab((s) => s.selection);
  const graph = useLab((s) => s.project?.graph);
  if (!selection || !graph) return null;

  switch (selection.type) {
    case 'service': {
      const node = graph.nodes.find((n) => n.id === selection.id);
      if (!node) return null;
      const environment = environmentOf(graph, node);
      return (
        <InspectorShell
          resetKey={node.id}
          eyebrow={node.kind}
          title={node.name}
          badge={environment && <EnvChip name={environment.name} tier={environment.tier} />}
          tabs={[
            { id: 'settings', label: 'Settings', content: <SettingsTab node={node} /> },
            { id: 'variables', label: 'Variables', content: <VariablesTab node={node} /> },
            { id: 'networking', label: 'Networking', content: <NetworkingTab node={node} /> },
            { id: 'deploy', label: 'Deploy', content: <DeployTab node={node} /> },
            ...(node.kind === 'database' && node.engine === 'postgres'
              ? [{ id: 'sql', label: 'SQL', content: <SqlTab nodeId={node.id} /> }]
              : []),
          ]}
        />
      );
    }
    case 'host': {
      const host = graph.hosts.find((h) => h.id === selection.id);
      if (!host) return null;
      if (isCluster(host)) return <ClusterInspector host={host} />;
      return host.kind === 'server' ? (
        <HostInspector host={host} />
      ) : (
        <ManagedHostInspector host={host} />
      );
    }
    case 'network': {
      const network = graph.networks.find((n) => n.id === selection.id);
      return network ? <NetworkInspector network={network} /> : null;
    }
    case 'dnsZone': {
      const zone = graph.dnsZones.find((z) => z.id === selection.id);
      return zone ? <DnsZoneInspector zone={zone} /> : null;
    }
    case 'edge':
      return <EdgeInspector edgeId={selection.id} />;
  }
}
