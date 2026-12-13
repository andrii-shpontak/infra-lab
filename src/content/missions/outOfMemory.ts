import { addApiStack, addServer, fromInternet, newProject } from './builders';
import {
  containerRunning,
  dependencyWorks,
  findService,
  reaches,
} from '../../engine/missions/checks';
import type { GoalResult, Mission } from '../../engine/missions/types';

const SITE = 'https://app.example.com';
const PEAK_MEMORY_MB = 600;

const notDone = (detail: string): GoalResult => ({ done: false, detail, trace: null });

export const outOfMemory: Mission = {
  id: 'out-of-memory',
  number: 18,
  title: 'Out of memory',
  tagline: 'The API dies with exit code 137, and a bigger limit is not the whole story.',
  topics: [
    'Exit code 137',
    'Container limit vs server RAM',
    'No swap on cloud VMs',
    'docker stats',
  ],
  brief: [
    'https://app.example.com answers with an error. web-1 (203.0.113.2) is a DigitalOcean droplet with 1 GB of RAM and runs Caddy, api and Postgres. Nothing was deployed today, yet api has been restarting for an hour.',
    'Open the Terminal tab and pick web-1. docker ps shows api as Restarting (137): the kernel keeps killing it. Find out who sets the limit it hits, and what the server can really give.',
    'api honestly needs about 600 MB at its peak, so shrinking it is not the fix. Let https://app.example.com reaching api be the final proof.',
  ],
  build(random, now) {
    const project = newProject(18, 'Out of memory', random, now);
    const host = addServer(project, random, 'web-1', 'digitalocean');
    host.size = { cpu: 1, memoryMb: 1024 };
    const { api } = addApiStack(project, random, host, 'app.example.com');
    api.resources.memoryMb = 256;
    api.performance.peakMemoryMb = PEAK_MEMORY_MB;
    return project;
  },
  goals: [
    {
      id: 'site-up',
      text: `${SITE} reaches api`,
      keep: false,
      check: (graph) => reaches(graph, fromInternet(SITE), { service: 'api' }),
    },
    {
      id: 'api-running',
      text: 'api runs without being killed (docker ps shows Up)',
      keep: false,
      check: (graph) => containerRunning(graph, { service: 'api' }, fromInternet(SITE)),
    },
    {
      id: 'postgres-running',
      text: 'postgres keeps running',
      keep: true,
      check: (graph) => containerRunning(graph, { service: 'postgres' }),
    },
    {
      id: 'api-needs-memory',
      text: `api still needs ${String(PEAK_MEMORY_MB)} MB at its peak`,
      keep: true,
      check(graph) {
        const api = findService(graph, 'api');
        if (api?.kind !== 'app') return notDone("api doesn't exist.");
        if (api.performance.peakMemoryMb < PEAK_MEMORY_MB || api.replicas < 1) {
          return notDone(
            `api only needs ${String(api.performance.peakMemoryMb)} MB now: the problem was solved by hiding it, not by giving api the memory it needs.`,
          );
        }
        return { done: true, detail: null, trace: null };
      },
    },
    {
      id: 'api-database',
      text: 'api still reaches postgres',
      keep: true,
      check: (graph) => dependencyWorks(graph, { service: 'api' }, { service: 'postgres' }),
    },
  ],
  hints: [
    "On web-1 run docker ps: api is Restarting (137). 137 is 128 + 9, SIGKILL. Then docker inspect api --format '{{.State.OOMKilled}}' prints true, so the kernel killed it for memory, and docker inspect api --format '{{.HostConfig.Memory}}' prints its limit in bytes (268435456 = 256 MB). docker stats shows 0B / 0B for a dead container.",
    'api has a 256 MB memory limit and peaks at about 600 MB, so its cgroup kills it at 256. Select api, open Deploy and raise the memory limit to 700 MB. Run docker ps again: api still restarts.',
    'The limit is no longer the problem, the server is: dmesg now says "Out of memory: Killed process" instead of "Memory cgroup out of memory", and free -m shows a 1024 MB server with no swap. The operating system takes about 300 MB, api 600, Postgres 200 and Caddy 40: that is more than 1 GB.',
    'Select web-1 and set its memory to 2048 MB (the s-1vcpu-2gb droplet). Run free -m and docker stats --no-stream: everything fits. Check docker ps and the trace of https://app.example.com.',
  ],
  lessons: [
    {
      text: 'A container limit and the server memory are two different ceilings. A process over its own limit is killed by its cgroup (OOMKilled, exit code 137); when the sum of all processes passes the RAM of the server, the kernel kills the biggest one. Docker reports both as OOMKilled, and only dmesg tells them apart.',
      docsUrl: 'https://docs.docker.com/engine/containers/resource_constraints/',
    },
    {
      text: 'Cloud VMs have no swap by default, so there is no slow-but-alive middle ground: a server that runs out of memory kills a process at once. Add up the real peaks of every container plus the operating system (about 300 MB) before choosing the size.',
      docsUrl:
        'https://docs.docker.com/engine/containers/resource_constraints/#limit-a-containers-access-to-memory',
    },
    {
      text: 'docker stats shows what each container uses against its limit, and free -m shows what the whole server has. Compare them before raising any limit.',
      docsUrl: 'https://docs.docker.com/reference/cli/docker/container/stats/',
    },
    {
      text: 'In Kubernetes the same mistake shows up as a Pod in OOMKilled and then CrashLoopBackOff; kubectl describe pod prints Last State: Terminated, Reason: OOMKilled.',
      docsUrl: 'https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/',
    },
  ],
};
