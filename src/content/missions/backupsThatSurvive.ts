import { addApiStack, addServer, fromInternet, newProject } from './builders';
import { dependencyWorks, findService, reaches } from '../../engine/missions/checks';
import type { GoalResult, Mission } from '../../engine/missions/types';
import type { DatabaseNode, InfraGraph } from '../../engine/model/types';
import { backupDrill } from '../../engine/resources/backup';
import { ALMOST_FULL_PERCENT, hostDisk } from '../../engine/resources/disk';

const SITE = 'https://app.example.com';

const notDone = (detail: string): GoalResult => ({ done: false, detail, trace: null });
const ok: GoalResult = { done: true, detail: null, trace: null };

function withDrill(
  graph: InfraGraph,
  check: (db: DatabaseNode, drill: ReturnType<typeof backupDrill>) => GoalResult,
): GoalResult {
  const postgres = findService(graph, 'postgres');
  if (postgres?.kind !== 'database') return notDone("postgres doesn't exist.");
  return check(postgres, backupDrill(graph, postgres));
}

function survives(graph: InfraGraph, id: 'compose-down-v' | 'server-lost'): GoalResult {
  return withDrill(graph, (_db, drill) => {
    const scenario = drill.scenarios.find((candidate) => candidate.id === id);
    return scenario?.survives === true ? ok : notDone(scenario?.explanation ?? 'No backup.');
  });
}

export const backupsThatSurvive: Mission = {
  id: 'backups-that-survive',
  number: 20,
  title: 'Backups that survive',
  tagline: 'The backups were there. They died together with the database.',
  topics: ['3-2-1 rule', 'docker compose down -v', 'pg_dump', 'Testing restores'],
  brief: [
    'Last month someone tidied web-1 with docker compose down -v, and three weeks of orders vanished. The team swears there was a backup: a daily dump, kept for seven days. It lived in a named volume, and -v deletes the named volumes together with the database.',
    'web-1 (203.0.113.2) is a Hetzner server with a 40 GB disk and runs Caddy, api and Postgres (a 5 GB volume). Select postgres and open the Backups section of its Deploy tab: it plays three disasters against the current setup.',
    'Make the backup survive docker compose down -v and the loss of the whole server, and lose at most an hour of data. Do not fill the disk while you do it.',
  ],
  build(random, now) {
    const project = newProject(20, 'Backups that survive', random, now);
    const host = addServer(project, random, 'web-1');
    host.diskGb = 40;
    const { postgres } = addApiStack(project, random, host, 'app.example.com');
    postgres.volume = { sizeGb: 5 };
    postgres.backup = { schedule: 'daily', destination: 'named-volume', retentionDays: 7 };
    return project;
  },
  goals: [
    {
      id: 'survives-down-v',
      text: 'The backup survives docker compose down -v',
      keep: false,
      check: (graph) => survives(graph, 'compose-down-v'),
    },
    {
      id: 'survives-server-loss',
      text: 'The backup survives the loss of the server',
      keep: false,
      check: (graph) => survives(graph, 'server-lost'),
    },
    {
      id: 'one-hour',
      text: 'At most one hour of data can be lost (hourly dumps)',
      keep: false,
      check: (graph) =>
        withDrill(graph, (_db, drill) =>
          drill.maxDataLossHours !== null && drill.maxDataLossHours <= 1
            ? ok
            : notDone(
                drill.maxDataLossHours === null
                  ? 'There is no backup.'
                  : `You can lose up to ${String(drill.maxDataLossHours)} hours of data: dump more often.`,
              ),
        ),
    },
    {
      id: 'disk-below-limit',
      text: `web-1's disk stays below ${String(ALMOST_FULL_PERCENT)}% used`,
      keep: true,
      check(graph) {
        const host = graph.hosts.find((candidate) => candidate.name === 'web-1');
        if (host === undefined) return notDone("web-1 doesn't exist.");
        const disk = hostDisk(graph, host);
        if (disk.percent < ALMOST_FULL_PERCENT) return ok;
        const backups = disk.breakdown.find((item) => item.category === 'backups');
        return notDone(
          `web-1's disk is ${String(Math.round(disk.percent))}% used${backups === undefined ? '' : `; the dumps alone take ${backups.gb.toFixed(0)} GB on the same disk`}.`,
        );
      },
    },
    {
      id: 'api-database',
      text: 'api still reaches postgres',
      keep: true,
      check: (graph) => dependencyWorks(graph, { service: 'api' }, { service: 'postgres' }),
    },
    {
      id: 'site-up',
      text: `${SITE} reaches api`,
      keep: true,
      check: (graph) => reaches(graph, fromInternet(SITE), { service: 'api' }),
    },
  ],
  hints: [
    'On web-1 run docker volume ls: next to postgres-data there is postgres-backups. docker compose down -v removes every named volume of the project, both of them. Select postgres and read the Backups table in its Deploy tab: the first row is a cross.',
    'A host directory (/var/backups/production-postgres) survives down -v: du -sh /var/backups/* shows it. But it sits on the disk of the same server, so a dead server takes the database and its dumps together (the second row stays a cross). Only a copy outside the server survives.',
    'Set the destination to Object storage (S3) and the schedule to Hourly. Be careful with the disk: hourly dumps with 7 days of retention are 168 dumps, and kept on the server (a named volume or host directory) they would fill it; with object storage the server keeps only the last few hours before the uploader has copied them to the bucket. df -h shows it.',
    'In the generated README the Backups section has the restore command (rclone cat … from the bucket | gunzip -c | docker compose exec -T postgres psql …), and the S3 keys go into .env. A backup nobody has restored is not a backup: restore the latest dump into a spare database regularly.',
  ],
  lessons: [
    {
      text: 'The 3-2-1 rule: three copies of the data, on two kinds of media, one of them off-site. A dump next to the database it protects is one copy of the failure, not two.',
      docsUrl: 'https://www.postgresql.org/docs/current/backup-dump.html',
    },
    {
      text: 'docker compose down -v deletes the named volumes of the project along with the containers. Anything that must outlive it, such as backups, belongs outside those volumes.',
      docsUrl: 'https://docs.docker.com/reference/cli/docker/compose/down/',
    },
    {
      text: 'pg_dump writes a consistent logical dump of one database while it runs; a dump every hour means losing up to an hour of writes. Continuous archiving (WAL) goes further, at the cost of more moving parts.',
      docsUrl: 'https://www.postgresql.org/docs/current/backup-dump.html',
    },
    {
      text: 'A backup you have never restored is a hope. Restore the latest dump into a spare database on a schedule, and time it: that is your real recovery time.',
      docsUrl: 'https://www.postgresql.org/docs/current/backup.html',
    },
  ],
};
