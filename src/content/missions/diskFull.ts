import { addApiStack, addServer, newProject } from './builders';
import { containerRunning, dependencyWorks, findService } from '../../engine/missions/checks';
import type { GoalResult, Mission } from '../../engine/missions/types';
import { ALMOST_FULL_PERCENT, hostDisk } from '../../engine/resources/disk';

const notDone = (detail: string): GoalResult => ({ done: false, detail, trace: null });

export const diskFull: Mission = {
  id: 'disk-full',
  number: 19,
  title: 'Disk full',
  tagline: 'Postgres will not start: no space left on device.',
  topics: ['json-file log rotation', 'du vs docker system df', 'daemon.json log-opts', 'ENOSPC'],
  brief: [
    'Three months after launch, https://app.example.com loads but every page that needs the database fails. web-1 (203.0.113.2) is a Hetzner server with a 40 GB disk and runs Caddy, api and Postgres. Postgres keeps restarting, and nobody touched it.',
    'Start in the Terminal tab on web-1: docker ps, docker logs postgres, df -h. Then find out what ate the disk. docker system df is a poor guide here, so be suspicious of what it does not show.',
    'The data in Postgres (a 2 GB volume) is precious: free the space without deleting it. A bigger disk only postpones the problem, so the fix has to stop the growth.',
  ],
  build(random, now) {
    const project = newProject(19, 'Disk full', random, now);
    const host = addServer(project, random, 'web-1');
    host.diskGb = 40;
    const { api, postgres } = addApiStack(project, random, host, 'app.example.com');
    api.performance.logMbPerDay = 400;
    api.logging = null;
    postgres.volume = { sizeGb: 2 };
    return project;
  },
  goals: [
    {
      id: 'disk-below-limit',
      text: `web-1's disk is below ${String(ALMOST_FULL_PERCENT)}% used`,
      keep: false,
      check(graph) {
        const host = graph.hosts.find((candidate) => candidate.name === 'web-1');
        if (host === undefined) return notDone("web-1 doesn't exist.");
        const disk = hostDisk(graph, host);
        if (disk.percent < ALMOST_FULL_PERCENT) return { done: true, detail: null, trace: null };
        const biggest = [...disk.breakdown].sort((a, b) => b.gb - a.gb)[0];
        return notDone(
          `web-1's disk is ${String(Math.round(disk.percent))}% used (${disk.usedGb.toFixed(1)} of ${String(disk.sizeGb)} GB wanted)${biggest === undefined ? '' : `; the biggest item is ${biggest.label}, ${biggest.gb.toFixed(1)} GB`}.`,
        );
      },
    },
    {
      id: 'postgres-running',
      text: 'postgres runs without crashing',
      keep: false,
      check: (graph) => containerRunning(graph, { service: 'postgres' }),
    },
    {
      id: 'api-database',
      text: 'api reaches postgres',
      keep: false,
      check: (graph) => dependencyWorks(graph, { service: 'api' }, { service: 'postgres' }),
    },
    {
      id: 'logs-bounded',
      text: "api's logs are limited (json-file max-size and max-file)",
      keep: false,
      check(graph) {
        const api = findService(graph, 'api');
        if (api?.kind !== 'app') return notDone("api doesn't exist.");
        return api.logging === null
          ? notDone(
              'api writes json-file logs without rotation: the file grows until the disk is full, however big the disk is.',
            )
          : { done: true, detail: null, trace: null };
      },
    },
    {
      id: 'data-kept',
      text: 'postgres still has its 2 GB volume',
      keep: true,
      check(graph) {
        const postgres = findService(graph, 'postgres');
        if (postgres?.kind !== 'database') return notDone("postgres doesn't exist.");
        if (postgres.volume === null || postgres.volume.sizeGb < 2) {
          return notDone(
            'The volume of postgres is gone or smaller: space was freed by deleting data.',
          );
        }
        return { done: true, detail: null, trace: null };
      },
    },
  ],
  hints: [
    'On web-1 run docker ps (postgres is Restarting (1)) and docker logs postgres: "No space left on device". Then df -h: / is at 100%. api still answers, because only databases crash on ENOSPC.',
    'Run docker system df: it shows a few GB, nowhere near 40. It does not count container logs. du -sh /var/lib/docker/containers/* lists them, and one log is about 35 GB: the api container, writing 400 MB a day since the start with no rotation.',
    'Select api, open Deploy and turn on Log rotation (max-size 10 MB, max-file 3). That is the logging section the generated docker-compose.yml gets. Check the disk in the server inspector, and df -h again.',
    'Postgres comes back by itself once there is room, because Docker restarts it. To protect every container on the server, put {"log-driver": "json-file", "log-opts": {"max-size": "10m", "max-file": "3"}} into /etc/docker/daemon.json and recreate the containers: the default only applies to new ones.',
  ],
  lessons: [
    {
      text: 'The json-file logging driver keeps every line forever unless max-size and max-file are set, so a chatty container fills the disk slowly and then all at once. Set them per service in compose, or for the whole server in daemon.json.',
      docsUrl: 'https://docs.docker.com/engine/logging/drivers/json-file/',
    },
    {
      text: 'docker system df counts images, containers, volumes and build cache, not the log files of the containers. du -sh /var/lib/docker/containers/* shows what it hides.',
      docsUrl: 'https://docs.docker.com/reference/cli/docker/system/df/',
    },
    {
      text: 'A database cannot write when the disk is full, so it crashes and restarts in a loop (ENOSPC, "No space left on device") while the apps in front of it keep running. A bigger disk only delays that day: stop the growth first.',
      docsUrl: 'https://docs.docker.com/engine/logging/configure/',
    },
    {
      text: 'Changing log-opts in /etc/docker/daemon.json applies only to containers created afterwards, and needs a restart of the Docker daemon. Existing containers keep the logging config they were created with.',
      docsUrl: 'https://docs.docker.com/engine/logging/drivers/json-file/',
    },
  ],
};
