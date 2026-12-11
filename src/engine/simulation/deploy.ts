import {
  emit,
  serviceAt,
  spawn,
  START_MS,
  type Deployment,
  type Instance,
  type Service,
  type SimState,
} from './state';

const ROLLING_PAUSE_MS = 2_000;
const ROLLBACK_MS = 60_000;
const CANARY_WEIGHT_WINDOW_MS = 30_000;
const CANARY_MAX_ERROR_RATE = 0.05;

const plural = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

/** What docker-rollout, Swarm or a canary check wait for: the container runs and passes its own healthcheck. */
const isHealthy = (instance: Instance): boolean =>
  instance.status === 'running' && !instance.broken;

const olds = (service: Service) => service.instances.filter((i) => i.version === 'old');

export function startDeploy(state: SimState, service: Service, broken: boolean): void {
  const { node } = service;
  const at = serviceAt(node);
  if (service.deployment !== null) {
    emit(
      state,
      'deploy',
      `${node.name} is already being deployed; the new deploy was ignored.`,
      at,
    );
    return;
  }
  const { strategy, migration } = node.release;
  const count = Math.max(1, service.instances.length);
  emit(
    state,
    'deploy',
    `Deploying ${node.name} with ${strategy}: ${plural(count, 'instance')}${broken ? ', and this release is broken' : ''}.`,
    at,
  );
  if (migration === 'breaking') {
    service.schemaBreaking = true;
    emit(
      state,
      'deploy',
      `${node.name} runs a breaking migration first: the running version can't work with the new schema, so its requests that touch the database fail until its instances are replaced.`,
      at,
    );
  } else if (migration === 'expand-contract') {
    emit(
      state,
      'deploy',
      `${node.name} runs an expand-contract migration: the schema works for the old and the new version, so nothing breaks while both run.`,
      at,
    );
  }

  const deployment: Deployment = {
    strategy,
    broken,
    startedAt: state.sim.t,
    fresh: [],
    pending: null,
    canary: null,
    observeFrom: null,
    promoted: false,
    switched: false,
  };
  service.deployment = deployment;

  if (strategy === 'recreate') {
    service.instances = [];
    for (let n = 0; n < count; n += 1) {
      deployment.fresh.push(spawn(state, service, { version: 'new', broken, inSet: true }));
    }
    emit(
      state,
      'deploy',
      `recreate stopped every old ${node.name} instance before starting the new ones: nothing serves requests until they listen (about ${String(START_MS / 1000)} s).`,
      at,
    );
  } else if (strategy === 'blue-green') {
    for (let n = 0; n < count; n += 1) {
      deployment.fresh.push(spawn(state, service, { version: 'new', broken, staged: true }));
    }
  }
}

function rollback(state: SimState, service: Service, reason: string): void {
  const deployment = service.deployment;
  if (deployment === null) return;
  service.instances = service.instances.filter((i) => !deployment.fresh.includes(i));
  service.deployment = null;
  const migrated = service.schemaBreaking
    ? ' The breaking migration already changed the database, so the old version keeps failing on queries until the schema is fixed too.'
    : '';
  emit(
    state,
    'deploy',
    `Rolled back ${service.node.name}: ${reason}. The ${plural(olds(service).length, 'old instance')} keep serving.${migrated}`,
    serviceAt(service.node),
  );
}

function finish(state: SimState, service: Service): void {
  const deployment = service.deployment;
  if (deployment === null) return;
  service.deployment = null;
  service.schemaBreaking = false;
  emit(
    state,
    'deploy',
    `Deploy of ${service.node.name} finished: ${plural(deployment.fresh.length, 'new instance')} serve traffic.`,
    serviceAt(service.node),
  );
}

const allRunning = (service: Service): boolean =>
  service.instances.every((i) => i.version === 'old' || i.status === 'running');

function advanceRolling(state: SimState, service: Service, now: number): void {
  const deployment = service.deployment;
  if (deployment === null) return;
  const hasHealthcheck = service.node.healthcheck !== null;
  const { pending } = deployment;
  if (pending !== null) {
    const ready = hasHealthcheck ? isHealthy(pending) : now - pending.createdAt >= ROLLING_PAUSE_MS;
    if (!ready) {
      if (hasHealthcheck && now - pending.createdAt >= ROLLBACK_MS) {
        rollback(
          state,
          service,
          `${pending.label} never passed its healthcheck within ${String(ROLLBACK_MS / 1000)} s`,
        );
      }
      return;
    }
    const oldest = olds(service)[0];
    if (oldest !== undefined) service.instances = service.instances.filter((i) => i !== oldest);
    deployment.pending = null;
    return;
  }
  if (olds(service).length === 0) {
    if (allRunning(service)) finish(state, service);
    return;
  }
  const fresh = spawn(state, service, { version: 'new', broken: deployment.broken });
  deployment.fresh.push(fresh);
  deployment.pending = fresh;
}

function advanceCanary(state: SimState, service: Service, now: number): void {
  const deployment = service.deployment;
  if (deployment === null) return;
  if (deployment.promoted) {
    advanceRolling(state, service, now);
    return;
  }
  let { canary } = deployment;
  if (canary === null) {
    canary = spawn(state, service, { version: 'new', broken: deployment.broken });
    deployment.canary = canary;
    deployment.fresh.push(canary);
    return;
  }
  const hasHealthcheck = service.node.healthcheck !== null;
  if (deployment.observeFrom === null) {
    if (canary.status === 'running' && (!hasHealthcheck || isHealthy(canary))) {
      deployment.observeFrom = now;
      canary.reqs = 0;
      canary.errs = 0;
      emit(
        state,
        'deploy',
        `${canary.label} is the canary: it gets about 10% of the requests for ${String(CANARY_WEIGHT_WINDOW_MS / 1000)} s while its error rate is measured.`,
        serviceAt(service.node),
      );
    } else if (hasHealthcheck && now - canary.createdAt >= ROLLBACK_MS) {
      rollback(
        state,
        service,
        `the canary ${canary.label} never passed its healthcheck within ${String(ROLLBACK_MS / 1000)} s`,
      );
    }
    return;
  }
  if (now - deployment.observeFrom < CANARY_WEIGHT_WINDOW_MS) return;
  const rate = canary.reqs === 0 ? 0 : canary.errs / canary.reqs;
  if (rate > CANARY_MAX_ERROR_RATE) {
    rollback(
      state,
      service,
      `the canary ${canary.label} failed ${String(Math.round(rate * 100))}% of its requests (limit ${String(CANARY_MAX_ERROR_RATE * 100)}%)`,
    );
    return;
  }
  emit(
    state,
    'deploy',
    `The canary ${canary.label} looks healthy (${String(Math.round(rate * 100))}% errors), so ${service.node.name} continues like a rolling deploy.`,
    serviceAt(service.node),
  );
  const oldest = olds(service)[0];
  if (oldest !== undefined) service.instances = service.instances.filter((i) => i !== oldest);
  deployment.promoted = true;
}

function advanceBlueGreen(state: SimState, service: Service, now: number): void {
  const deployment = service.deployment;
  if (deployment === null) return;
  const hasHealthcheck = service.node.healthcheck !== null;
  if (deployment.switched) {
    if (allRunning(service)) finish(state, service);
    return;
  }
  const ready = deployment.fresh.every((i) =>
    hasHealthcheck ? i.status === 'running' && !i.broken : true,
  );
  if (!ready) {
    if (now - deployment.startedAt >= ROLLBACK_MS) {
      rollback(
        state,
        service,
        `the new instances never passed their healthcheck within ${String(ROLLBACK_MS / 1000)} s, so traffic was never switched`,
      );
    }
    return;
  }
  service.instances = service.instances.filter((i) => i.version === 'new');
  for (const instance of deployment.fresh) {
    instance.staged = false;
    instance.inSet = true;
  }
  deployment.switched = true;
  emit(
    state,
    'deploy',
    `Traffic for ${service.node.name} switched to the new instances all at once.`,
    serviceAt(service.node),
  );
}

export function advanceDeployments(state: SimState, now: number): void {
  for (const service of state.services) {
    const deployment = service.deployment;
    if (deployment === null) continue;
    switch (deployment.strategy) {
      case 'recreate':
        if (deployment.fresh.every((i) => i.status !== 'starting')) finish(state, service);
        break;
      case 'rolling':
        advanceRolling(state, service, now);
        break;
      case 'canary':
        advanceCanary(state, service, now);
        break;
      case 'blue-green':
        advanceBlueGreen(state, service, now);
        break;
    }
  }
}
