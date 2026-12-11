import { advanceCluster, killNode, restoreNode } from './cluster';
import { advanceDeployments, startDeploy } from './deploy';
import {
  emit,
  hostName,
  isServing,
  newErrors,
  RESTART_MS,
  serviceAt,
  spawn,
  STEP_MS,
  type Database,
  type Instance,
  type Service,
  type SimState,
} from './state';
import type { ErrorKind, SecondSample, SimCommand } from './types';

const QUEUE_CAP = 1000;
const QUEUE_TIMEOUT_S = 30;
const PASSIVE_PENALTY_MS = 30_000;
const PASSIVE_MAX_FAILS = 3;
const AUTOSCALE_TICK_MS = 15_000;
const SCALE_DOWN_TICKS = 4;
const CANARY_SHARE = 0.1;
const CLIENTS = 1000;
const MAX_DB_SLOWDOWN = 50;
/** One request is spread over a few latencies so p50 and p95 differ the way real ones do. */
const LATENCY_SPREAD: readonly (readonly [number, number])[] = [
  [0.8, 0.5],
  [1, 0.3],
  [1.5, 0.15],
  [2.5, 0.05],
];
const ORCHESTRATOR_NOTE =
  "compose doesn't autoscale; this is what an orchestrator (Kubernetes HPA, ECS) would do";

const dt = STEP_MS / 1000;
/** What a visitor measures when Cloudflare answers from the nearest edge. */
const CACHE_HIT_MS = 15;

function trafficRate(state: SimState, now: number): number {
  switch (state.sim.config.pattern) {
    case 'ramp':
      return state.rps * Math.min(1, 0.05 + now / 60_000);
    case 'spike':
      return state.rps * (now >= 30_000 && now < 40_000 ? 5 : 1);
    case 'steady':
      return state.rps;
  }
}

type FailureKind = '500' | '502';

function failureKind(instance: Instance): FailureKind | null {
  const { service } = instance;
  if (!isServing(instance)) return '502';
  if (instance.broken) return '500';
  if (instance.version === 'old' && service.schemaBreaking && service.dbs.length > 0) return '500';
  return null;
}

function advanceInstances(state: SimState, now: number): void {
  for (const service of state.services) {
    for (const instance of service.instances) {
      const hostUp = !state.downHosts.has(instance.hostId);
      if (
        instance.status === 'crashed' &&
        instance.restartAt !== null &&
        now >= instance.restartAt &&
        hostUp
      ) {
        instance.status = 'running';
        instance.restartAt = null;
        emit(
          state,
          'health',
          `${instance.label} is running again: ${service.cluster === null ? 'Docker' : 'the kubelet'} restarted the container.`,
          serviceAt(service.node),
        );
      } else if (instance.status === 'starting' && now >= instance.listensAt) {
        instance.status = 'running';
      }
      if (instance.awaitReady && instance.status === 'running' && !instance.broken) {
        instance.inSet = true;
        instance.awaitReady = false;
      }
    }
  }
}

/** An HPA reads CPU from metrics-server and divides it by the CPU request; lacking either it does nothing. */
function hpaCanAct(state: SimState, service: Service): boolean {
  const cluster = service.cluster;
  if (cluster === null) return true;
  const reason = !cluster.host.kubernetes.metricsServer
    ? `${cluster.host.name} runs no metrics-server, so the HPA reads its CPU as <unknown> and never scales`
    : service.node.resources.cpu <= 0
      ? 'it has no CPU request, so the HPA cannot compute a utilisation'
      : null;
  if (reason === null) return true;
  if (!state.hpaWarned.has(service.node.id)) {
    state.hpaWarned.add(service.node.id);
    emit(
      state,
      'scale',
      `HPA ${service.node.name} cannot act: ${reason}.`,
      serviceAt(service.node),
    );
  }
  return false;
}

function autoscale(state: SimState, now: number): void {
  if (now === 0 || now % AUTOSCALE_TICK_MS !== 0) return;
  for (const service of state.services) {
    const { autoscaling } = service.node;
    const average =
      service.scaleCpuSamples === 0 ? 0 : service.scaleCpuSum / service.scaleCpuSamples;
    service.scaleCpuSum = 0;
    service.scaleCpuSamples = 0;
    if (autoscaling === null || service.deployment !== null) continue;
    if (service.cluster !== null && !hpaCanAct(state, service)) continue;
    const name = service.node.name;
    const note = service.cluster === null ? ` In real life ${ORCHESTRATOR_NOTE}.` : '';
    const subject = service.cluster === null ? name : `HPA ${name}`;
    const count = service.instances.length;
    const starting = service.instances.some(
      (i) => i.status === 'starting' || i.status === 'pending',
    );
    if (average > autoscaling.targetCpuPercent && count < autoscaling.max && !starting) {
      service.lowTicks = 0;
      spawn(state, service, { version: 'old', broken: false });
      emit(
        state,
        'scale',
        `${subject}: average CPU ${String(Math.round(average))}% is above the ${String(autoscaling.targetCpuPercent)}% target, adding instance ${String(count + 1)} of at most ${String(autoscaling.max)}.${note}`,
        serviceAt(service.node),
      );
    } else if (average < autoscaling.targetCpuPercent / 2 && count > autoscaling.min) {
      service.lowTicks += 1;
      if (service.lowTicks >= SCALE_DOWN_TICKS) {
        service.lowTicks = 0;
        service.instances.pop();
        emit(
          state,
          'scale',
          `${subject}: average CPU stayed under ${String(Math.round(autoscaling.targetCpuPercent / 2))}% for ${String((SCALE_DOWN_TICKS * AUTOSCALE_TICK_MS) / 1000)} s, removing an instance (${String(count - 1)} left, at least ${String(autoscaling.min)}).${note}`,
          serviceAt(service.node),
        );
      }
    } else {
      service.lowTicks = 0;
    }
  }
}

function activeHealth(state: SimState, now: number): void {
  for (const service of state.services) {
    const { healthcheck } = service.node;
    for (const instance of service.instances) {
      const failing = failureKind(instance) !== null;
      if (state.health === 'passive') {
        if (instance.wasExcluded && now >= instance.excludedUntil && !failing) {
          instance.wasExcluded = false;
          emit(
            state,
            'health',
            `${proxyName(state)} sends requests to ${instance.label} again: it works.`,
            serviceAt(service.node),
          );
        }
        continue;
      }
      if (state.health !== 'active' || healthcheck === null) continue;
      const intervalMs = healthcheck.intervalSec * 1000;
      if (failing) {
        instance.goodSince = null;
        instance.badSince ??= now;
        if (!instance.excluded && now - instance.badSince >= 2 * intervalMs) {
          instance.excluded = true;
          if (service.cluster === null || isServing(instance)) {
            emit(
              state,
              'health',
              service.cluster === null
                ? `${proxyName(state)} took ${instance.label} out of rotation: it failed its healthcheck (${healthcheck.path}) for ${String(2 * healthcheck.intervalSec)} s.`
                : `The Service removed ${instance.label} from its endpoints: its readinessProbe (${healthcheck.path}) has failed for ${String(2 * healthcheck.intervalSec)} s.`,
              serviceAt(service.node),
            );
          }
        }
      } else {
        instance.badSince = null;
        instance.goodSince ??= now;
        if (instance.excluded && now - instance.goodSince >= intervalMs) {
          instance.excluded = false;
          emit(
            state,
            'health',
            service.cluster === null
              ? `${proxyName(state)} put ${instance.label} back in rotation: its healthcheck (${healthcheck.path}) passes again.`
              : `The Service lists ${instance.label} as an endpoint again: its readinessProbe (${healthcheck.path}) passes.`,
            serviceAt(service.node),
          );
        }
      }
    }
  }
}

const proxyName = (state: SimState): string =>
  state.balancer ?? state.proxies.at(-1)?.name ?? 'The proxy';

function isEligible(state: SimState, instance: Instance, now: number): boolean {
  // A pod that is not running is not Ready, so a Service never lists it as an endpoint.
  if (instance.service.cluster !== null && !isServing(instance)) return false;
  if (state.health === 'passive') return now >= instance.excludedUntil;
  if (state.health === 'active' && instance.service.node.healthcheck !== null)
    return !instance.excluded;
  return true;
}

function clientShares(state: SimState, count: number): number[] {
  let shares = state.clientBuckets.get(count);
  if (shares === undefined) {
    const counts = new Array<number>(count).fill(0);
    for (let client = 0; client < CLIENTS; client += 1) {
      const hash = Math.imul(client + 1, 2654435761) >>> 0;
      const slot = (hash ^ (hash >>> 15)) % count;
      counts[slot] = (counts[slot] ?? 0) + 1;
    }
    shares = counts.map((n) => n / CLIENTS);
    state.clientBuckets.set(count, shares);
  }
  return shares;
}

function weightsFor(state: SimState, eligible: Instance[]): number[] {
  if (state.policy === 'ip-hash') return clientShares(state, eligible.length);
  if (state.policy === 'least-connections') {
    const reference = Math.max(...eligible.map((i) => i.service.mu));
    return eligible.map((i) => {
      if (!isServing(i)) return reference;
      const waitSeconds = i.queue / i.service.mu;
      return i.service.mu / (1 + 10 * waitSeconds);
    });
  }
  return eligible.map(() => 1);
}

function distribute(state: SimState, now: number, offered: number): void {
  const { errors } = state.acc;
  const pool = state.services.flatMap((service) => service.instances.filter((i) => i.inSet));
  if (pool.length === 0) {
    errors['502'] += offered;
    return;
  }
  const eligible = pool.filter((i) => isEligible(state, i, now));
  if (eligible.length === 0) {
    errors['503'] += offered;
    return;
  }
  const canary = eligible.find(
    (i) => i === i.service.deployment?.canary && i.service.deployment.observeFrom !== null,
  );
  const weights = weightsFor(state, eligible);
  const total = weights.reduce((sum, w) => sum + w, 0);
  eligible.forEach((instance, index) => {
    const weight = (weights[index] ?? 0) / total;
    instance.arrive =
      canary === undefined || eligible.length === 1
        ? offered * weight
        : instance === canary
          ? offered * CANARY_SHARE
          : (offered * (1 - CANARY_SHARE) * weight) /
            (1 - (weights[eligible.indexOf(canary)] ?? 0) / total);
  });

  if (state.health !== 'passive') return;
  let leftover = 0;
  for (const instance of eligible) {
    const kind = failureKind(instance);
    if (kind === null) continue;
    const allowed = Math.min(instance.arrive, PASSIVE_MAX_FAILS);
    leftover += instance.arrive - allowed;
    instance.arrive = allowed;
    instance.excludedUntil = now + PASSIVE_PENALTY_MS;
    if (!instance.wasExcluded) {
      instance.wasExcluded = true;
      emit(
        state,
        'health',
        `${proxyName(state)} stopped sending requests to ${instance.label} for ${String(PASSIVE_PENALTY_MS / 1000)} s after failed requests (passive health check).`,
        serviceAt(instance.service.node),
      );
    }
  }
  if (leftover === 0) return;
  const healthy = eligible.filter((i) => failureKind(i) === null);
  if (healthy.length === 0) {
    errors['502'] += leftover;
    return;
  }
  for (const instance of healthy) instance.arrive += leftover / healthy.length;
}

function refreshDatabases(state: SimState): void {
  for (const database of state.databases) database.connections = 0;
  for (const service of state.services) {
    const serving = service.instances.filter(isServing).length;
    for (const database of service.dbs) {
      database.connections += serving * service.node.performance.dbPoolSize;
    }
  }
  for (const database of state.databases) {
    const { queryMs, maxConnections } = database.node.performance;
    const base = queryMs * database.factor;
    database.effMs = base * Math.min(MAX_DB_SLOWDOWN, 1 / Math.max(0.05, 1 - database.util));
    const over = database.connections > maxConnections;
    if (over !== database.overLimit) {
      database.overLimit = over;
      emit(
        state,
        'health',
        over
          ? `${database.node.name} is out of connections: ${String(database.connections)} wanted, ${String(maxConnections)} allowed. The extra ones are refused, so some requests fail with 500 "too many connections".`
          : `${database.node.name} has enough connections again (${String(database.connections)} of ${String(maxConnections)}).`,
        serviceAt(database.node),
      );
    }
  }
  for (const service of state.services) {
    const { performance, resources } = service.node;
    const cpuCap = (resources.cpu * 1000) / performance.cpuMsPerRequest;
    const perRequestDb =
      service.dbs.length === 0
        ? 0
        : (service.dbs.reduce((sum, d) => sum + d.effMs, 0) / service.dbs.length) *
          performance.dbQueriesPerRequest;
    const poolCap = perRequestDb === 0 ? Infinity : (performance.dbPoolSize * 1000) / perRequestDb;
    service.mu = Math.min(cpuCap, poolCap);
    service.baseMs = performance.cpuMsPerRequest + perRequestDb;
    service.dbDown = service.dbs.some(
      (d) => d.unreachable || d.down || (d.hostId !== null && state.downHosts.has(d.hostId)),
    );
    service.dbFail = service.dbs.reduce(
      (survive, d) =>
        survive * (1 - (d.overLimit ? 1 - d.node.performance.maxConnections / d.connections : 0)),
      1,
    );
    service.dbFail = 1 - service.dbFail;
  }
}

function recordLatency(state: SimState, base: number, weight: number): void {
  const noise = 0.95 + 0.1 * state.rng();
  for (const [factor, share] of LATENCY_SPREAD) {
    state.acc.latValues.push(base * factor * noise);
    state.acc.latWeights.push(weight * share);
  }
}

function processInstance(state: SimState, instance: Instance): void {
  const { service } = instance;
  const { errors } = state.acc;
  const arrived = instance.arrive;
  instance.arrive = 0;
  const kind = failureKind(instance);
  const tracked =
    service.deployment?.canary === instance && service.deployment.observeFrom !== null;
  if (kind !== null || service.dbDown) {
    errors[kind ?? '500'] += arrived;
    if (tracked) {
      instance.reqs += arrived;
      instance.errs += arrived;
    }
    if (!isServing(instance) && instance.queue > 0) {
      errors['502'] += instance.queue;
      instance.queue = 0;
    }
    return;
  }
  const refused = arrived * service.dbFail;
  errors['500'] += refused;
  const accepted = Math.min(arrived - refused, Math.max(0, QUEUE_CAP - instance.queue));
  errors['503'] += arrived - refused - accepted;
  if (tracked) {
    instance.reqs += arrived;
    instance.errs += arrived - accepted;
  }
  const waitMs = (instance.queue / service.mu) * 1000;
  instance.queue += accepted;
  const processed = Math.min(instance.queue, service.mu * dt);
  instance.queue -= processed;
  const limit = service.mu * QUEUE_TIMEOUT_S;
  if (instance.queue > limit) {
    errors['504'] += instance.queue - limit;
    instance.queue = limit;
  }
  if (processed > 0) {
    state.acc.ok += processed;
    service.servedAcc += processed;
    service.stepServed += processed;
    recordLatency(state, service.baseMs + waitMs, processed);
  }
  const usedCores = (processed / dt) * (service.node.performance.cpuMsPerRequest / 1000);
  const cpu = Math.min(100, (usedCores / service.node.resources.cpu) * 100);
  service.cpuAcc += cpu;
  service.cpuSamples += 1;
}

function updateDatabaseLoad(state: SimState): void {
  const queries = new Map<Database, number>();
  for (const service of state.services) {
    const perDatabase =
      (service.stepServed * service.node.performance.dbQueriesPerRequest) /
      Math.max(1, service.dbs.length);
    service.stepServed = 0;
    for (const database of service.dbs) {
      queries.set(database, (queries.get(database) ?? 0) + perDatabase);
    }
  }
  for (const database of state.databases) {
    const cores = state.graph.hosts.find((h) => h.id === database.hostId)?.size.cpu ?? 1;
    const capacity = (cores * 1000) / (database.node.performance.queryMs * database.factor);
    const demand = (queries.get(database) ?? 0) / dt;
    database.util += 0.2 * (demand / capacity - database.util);
  }
}

function percentile(values: number[], weights: number[], fraction: number): number {
  const order = values.map((_, i) => i).sort((a, b) => (values[a] ?? 0) - (values[b] ?? 0));
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total === 0) return 0;
  let cumulative = 0;
  for (const index of order) {
    cumulative += weights[index] ?? 0;
    if (cumulative >= fraction * total) return values[index] ?? 0;
  }
  return values[order.at(-1) ?? 0] ?? 0;
}

const round = (n: number, digits = 2): number => {
  const scale = 10 ** digits;
  return Math.round(n * scale) / scale;
};

function closeSecond(state: SimState): void {
  const { acc, sim } = state;
  const errors = newErrors();
  for (const key of Object.keys(errors) as ErrorKind[]) errors[key] = round(acc.errors[key]);
  const sample: SecondSample = {
    t: sim.t / 1000,
    offered: round(acc.offered),
    ok: round(acc.ok),
    errors,
    p50: round(percentile(acc.latValues, acc.latWeights, 0.5), 1),
    p95: round(percentile(acc.latValues, acc.latWeights, 0.95), 1),
    services: state.services.map((service) => ({
      nodeId: service.node.id,
      rps: round(service.servedAcc, 1),
      cpuPercent: round(service.cpuSamples === 0 ? 0 : service.cpuAcc / service.cpuSamples, 1),
      instances: service.instances.length,
      healthy: service.instances.filter((i) => isServing(i) && failureKind(i) === null).length,
      queue: round(
        service.instances.reduce((sum, i) => sum + i.queue, 0),
        1,
      ),
    })),
    databases: state.databases.map((database) => ({
      nodeId: database.node.id,
      connections: database.connections,
      maxConnections: database.node.performance.maxConnections,
      queryMs: round(database.effMs, 1),
    })),
  };
  sim.samples.push(sample);
  for (const service of state.services) {
    const serving = service.instances.filter(isServing).length;
    if (serving > 0 && service.cpuSamples > 0) {
      service.scaleCpuSum += service.cpuAcc / service.cpuSamples;
      service.scaleCpuSamples += 1;
    }
    service.servedAcc = 0;
    service.cpuAcc = 0;
    service.cpuSamples = 0;
  }
  state.acc = { offered: 0, ok: 0, errors: newErrors(), latValues: [], latWeights: [] };
}

function tick(state: SimState): void {
  const now = state.sim.t;
  advanceInstances(state, now);
  advanceCluster(state, now);
  advanceDeployments(state, now);
  autoscale(state, now);
  activeHealth(state, now);

  const arriving = trafficRate(state, now) * dt * (0.95 + 0.1 * state.rng());
  state.acc.offered += arriving;
  // A cache HIT is answered at the edge, even while the origin is down.
  const hits = arriving * state.cacheHit;
  const offered = arriving - hits;
  if (hits > 0) {
    state.acc.ok += hits;
    recordLatency(state, CACHE_HIT_MS, hits);
  }
  const proxyDown = state.proxies.some(
    (p) => p.placement !== null && state.downHosts.has(p.placement.hostId),
  );
  if (state.blocked || proxyDown) {
    state.acc.errors.unreachable += offered;
  } else if (state.services.length === 0) {
    state.acc.ok += offered;
    recordLatency(state, 2, offered);
  } else {
    refreshDatabases(state);
    distribute(state, now, offered);
    for (const service of state.services) {
      for (const instance of service.instances) processInstance(state, instance);
    }
    updateDatabaseLoad(state);
  }
  state.sim.t += STEP_MS;
  if (state.sim.t % 1000 === 0) closeSecond(state);
}

function findService(state: SimState, nodeId: string): Service | undefined {
  return state.services.find((service) => service.node.id === nodeId);
}

function crash(state: SimState, instance: Instance, restartAt: number | null): void {
  state.acc.errors['502'] += instance.queue;
  instance.queue = 0;
  instance.status = 'crashed';
  instance.restartAt = restartAt;
}

export function applyCommand(state: SimState, command: SimCommand): void {
  const now = state.sim.t;
  switch (command.kind) {
    case 'kill-host': {
      const name = hostName(state, command.hostId);
      state.downHosts.add(command.hostId);
      const lost = new Map<string, number>();
      for (const service of state.services) {
        for (const instance of service.instances.filter((i) => i.hostId === command.hostId)) {
          crash(state, instance, null);
          lost.set(service.node.name, (lost.get(service.node.name) ?? 0) + 1);
        }
      }
      const others = state.graph.nodes
        .filter((node) => node.placement?.hostId === command.hostId && !lost.has(node.name))
        .map((node) => node.name);
      const parts = [...[...lost].map(([n, c]) => (c > 1 ? `${n} ×${String(c)}` : n)), ...others];
      emit(
        state,
        'chaos',
        `Server ${name} went down${parts.length === 0 ? '' : `: ${parts.join(', ')} stopped with it`}.`,
        { type: 'host', id: command.hostId },
      );
      break;
    }
    case 'restore-host': {
      const name = hostName(state, command.hostId);
      state.downHosts.delete(command.hostId);
      for (const service of state.services) {
        for (const instance of service.instances) {
          if (
            instance.hostId === command.hostId &&
            instance.status === 'crashed' &&
            instance.restartAt === null
          ) {
            instance.restartAt = now + RESTART_MS;
          }
        }
      }
      emit(
        state,
        'chaos',
        `Server ${name} is back; its containers restart in ${String(RESTART_MS / 1000)} s.`,
        { type: 'host', id: command.hostId },
      );
      break;
    }
    case 'kill-node':
      killNode(state, command.hostId, command.nodeIndex);
      break;
    case 'restore-node':
      restoreNode(state, command.hostId, command.nodeIndex);
      break;
    case 'kill-instance': {
      const service = findService(state, command.nodeId);
      const target = service?.instances.find((i) => i.status === 'running' && i.inSet);
      if (service === undefined || target === undefined) {
        emit(state, 'info', 'There is no running instance of that service to kill.');
        break;
      }
      crash(state, target, now + RESTART_MS);
      emit(
        state,
        'chaos',
        service.cluster === null
          ? `Killed ${target.label} on ${hostName(state, target.hostId)}. Docker restarts it in ${String(RESTART_MS / 1000)} s (restart: unless-stopped).`
          : `Killed ${target.label}. The kubelet restarts the container in ${String(RESTART_MS / 1000)} s, and the Service stops sending it traffic until it is Ready again.`,
        serviceAt(service.node),
      );
      break;
    }
    case 'slow-database': {
      const database = state.databases.find((d) => d.node.id === command.nodeId);
      if (database === undefined) {
        emit(state, 'info', 'That database is not used by the services on the request path.');
        break;
      }
      database.factor = command.factor;
      emit(
        state,
        'chaos',
        `${database.node.name} queries are now ${String(command.factor)}× slower.`,
        serviceAt(database.node),
      );
      break;
    }
    case 'set-rps':
      state.rps = command.rps;
      emit(state, 'info', `Traffic is now ${String(command.rps)} requests per second.`);
      break;
    case 'deploy': {
      const service = findService(state, command.nodeId);
      if (service === undefined) {
        emit(
          state,
          'info',
          'That service is not on the request path, so there is nothing to deploy in the simulation.',
        );
        break;
      }
      startDeploy(state, service, command.broken);
      break;
    }
  }
}

export function advance(state: SimState, ms: number): void {
  state.carryMs += ms;
  while (state.carryMs >= STEP_MS) {
    state.carryMs -= STEP_MS;
    tick(state);
  }
}
