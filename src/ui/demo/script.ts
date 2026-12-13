import { runCommand, type FirewallRule, type Host, type TraceRequest } from '../../engine';
import { resolveEnvironment } from '../../store/environment';
import type { LabStore } from '../../store/labStore';
import { useTerminal } from '../terminal/terminalStore';

export const DEMO_DOMAIN = 'api.example.com';

export const DEMO_TRACE: TraceRequest = {
  source: { kind: 'internet' },
  target: `https://${DEMO_DOMAIN}`,
};

export interface DemoStep {
  id: string;
  caption: string;
  durationMs: number;
  /** On mobile the bottom panel is full screen, so steps that show the canvas must close it. */
  apply(store: LabStore, mobile?: boolean): void;
}

const HTTPS_PORT = 443;

const opensHttps = (rule: FirewallRule): boolean =>
  rule.ports.from <= HTTPS_PORT && HTTPS_PORT <= rule.ports.to;

// Found through the published port, because after the break no firewall rule names 443 any more.
function webHost(store: LabStore): Host {
  const graph = store.getState().project?.graph;
  const publisher = graph?.nodes.find((node) =>
    node.placement?.publish.some((port) => port.hostPort === HTTPS_PORT),
  );
  const host = graph?.hosts.find((h) => h.id === publisher?.placement?.hostId);
  if (host === undefined) throw new Error('The demo project has no host that publishes port 443');
  return host;
}

function runInTerminal(store: LabStore, command: string): void {
  const { project, laptopIp, activeEnvironmentId } = store.getState();
  if (!project) return;
  const environment = resolveEnvironment(project.graph, activeEnvironmentId);
  const result = runCommand(
    {
      project,
      vantage: { kind: 'laptop' },
      laptopIp,
      environmentId: environment?.id ?? null,
    },
    command,
  );
  const terminal = useTerminal.getState();
  terminal.setPlace('laptop');
  terminal.run(`${project.id}:laptop`, 'you@laptop:~$', command, result);
}

export const DEMO_STEPS: readonly DemoStep[] = [
  {
    id: 'design',
    caption: 'Design services, servers and networks',
    durationMs: 6000,
    apply(store) {
      const state = store.getState();
      state.setView('services');
      state.setBottomPanel({ open: false });
    },
  },
  {
    id: 'topology',
    caption: 'See where every container really runs',
    durationMs: 6000,
    apply(store) {
      store.getState().setView('topology');
    },
  },
  {
    id: 'trace',
    caption: 'Trace a request hop by hop',
    durationMs: 8000,
    apply(store, mobile = false) {
      store.getState().openTrace({ ...DEMO_TRACE });
      if (mobile) store.getState().setBottomPanel({ open: false });
    },
  },
  {
    id: 'break',
    caption: 'Break something: close port 443 in the cloud firewall...',
    durationMs: 6000,
    apply(store) {
      const state = store.getState();
      state.updateHost(webHost(store).id, (host) => {
        host.cloudFirewall.inbound = host.cloudFirewall.inbound.filter((rule) => !opensHttps(rule));
      });
      // The Changes tab should show only the fix, not the break.
      state.resetChangesBase();
    },
  },
  {
    id: 'blocked',
    caption: '...and see exactly where it stops',
    durationMs: 8000,
    apply(store, mobile = false) {
      store.getState().openTrace({ ...DEMO_TRACE });
      if (mobile) store.getState().setBottomPanel({ open: false });
    },
  },
  {
    id: 'fix',
    caption: 'Fix it: open 443 again and the packet gets through',
    durationMs: 8000,
    apply(store, mobile = false) {
      const state = store.getState();
      state.updateHost(webHost(store).id, (host) => {
        host.cloudFirewall.inbound.push({
          id: `demo-https-${String(host.cloudFirewall.inbound.length)}`,
          ports: { from: HTTPS_PORT, to: HTTPS_PORT },
          protocol: 'tcp',
          source: '0.0.0.0/0',
          description: 'HTTPS',
        });
      });
      state.openTrace({ ...DEMO_TRACE });
      if (mobile) state.setBottomPanel({ open: false });
    },
  },
  {
    id: 'changes',
    caption: 'Every fix changes real files',
    durationMs: 7000,
    apply(store) {
      store.getState().setBottomPanel({ open: true, tab: 'changes' });
    },
  },
  {
    id: 'terminal',
    caption: 'Debug it like on a real server',
    durationMs: 7000,
    apply(store) {
      store.getState().setBottomPanel({ open: true, tab: 'terminal' });
      runInTerminal(store, `curl -v https://${DEMO_DOMAIN}`);
    },
  },
];
