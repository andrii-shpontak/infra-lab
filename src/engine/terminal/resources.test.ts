import { describe, expect, it } from 'vitest';
import type { Host, LabProject } from '../model/types';
import { hostDisk } from '../resources/disk';
import { hostMemory } from '../resources/memory';
import { runCommand } from './run';
import { kubernetesLab, laptop, onHost, webLab } from './testProject';
import type { TerminalContext, TerminalResult } from './types';

const run = (ctx: TerminalContext, line: string): TerminalResult => runCommand(ctx, line);

const rowsOf = (result: TerminalResult): string[][] =>
  result.output.split('\n').map((line) => line.trim().split(/\s{2,}|\t/));

const words = (line: string): string[] => line.trim().split(/\s+/);

const rowStarting = (result: TerminalResult, start: string): string[] => {
  const line = result.output.split('\n').find((candidate) => candidate.startsWith(start));
  if (line === undefined) throw new Error(`no row starting with ${start} in:\n${result.output}`);
  return words(line);
};

function appOf(project: LabProject) {
  const api = project.graph.nodes.find((node) => node.name === 'api');
  if (api?.kind !== 'app') throw new Error('api expected');
  return api;
}

/** webLab with an api that needs 600 MB under a 256 MB limit on a 1 GB server. */
function oomLab(limitMb = 256, serverMb = 1024): { project: LabProject; host: Host } {
  const lab = webLab();
  lab.host.size.memoryMb = serverMb;
  const api = appOf(lab.project);
  api.resources.memoryMb = limitMb;
  api.performance.peakMemoryMb = 600;
  return lab;
}

/** webLab whose api writes 400 MB of logs a day on a 40 GB disk. */
function diskLab(): { project: LabProject; host: Host } {
  const lab = webLab();
  lab.host.diskGb = 40;
  appOf(lab.project).performance.logMbPerDay = 400;
  return lab;
}

describe('docker ps', () => {
  it('shows Restarting (137) for a container killed by its memory limit, also with -a', () => {
    const { project, host } = oomLab();
    for (const line of ['docker ps', 'docker ps -a']) {
      const result = run(onHost(project, host), line);
      expect(result.output).toMatch(/Restarting \(137\) 8 seconds ago.*production-api-1/);
      expect(result.output).toMatch(/Up 2 days.*production-postgres-1/);
    }
  });

  it('shows Restarting (1) for a database on a full disk, the apps stay Up', () => {
    const { project, host } = diskLab();
    const { output } = run(onHost(project, host), 'docker ps');
    expect(output).toMatch(/Restarting \(1\) 8 seconds ago.*production-postgres-1/);
    expect(output).toMatch(/Up 2 days.*production-api-1/);
  });

  it('says the same in docker compose ps', () => {
    const { project, host } = oomLab();
    expect(run(onHost(project, host), 'docker compose ps').output).toContain(
      'Restarting (137) 8 seconds ago',
    );
  });
});

describe('docker stats', () => {
  it('prints the contract columns and a note when it is not --no-stream', () => {
    const { project, host } = webLab();
    const result = run(onHost(project, host), 'docker stats');
    expect(result.output.split('\n')[0]).toMatch(
      /^CONTAINER ID\s+NAME\s+CPU %\s+MEM USAGE \/ LIMIT\s+MEM %\s+NET I\/O\s+BLOCK I\/O\s+PIDS$/,
    );
    expect(result.output).toContain('# note:');
    expect(run(onHost(project, host), 'docker stats --no-stream').output).not.toContain('# note:');
  });

  it('shows 0B / 0B and -- for a restarting container', () => {
    const { project, host } = oomLab();
    const row = rowsOf(run(onHost(project, host), 'docker stats --no-stream')).find((cells) =>
      cells.includes('production-api-1'),
    );
    expect(row).toEqual([
      expect.stringMatching(/^[0-9a-f]{12}$/),
      'production-api-1',
      '--',
      '0B / 0B',
      '--',
      '0B / 0B',
      '0B / 0B',
      '0',
    ]);
  });

  it('uses the app limit and, without a cgroup, the memory of the server', () => {
    const { project, host } = webLab();
    host.size.memoryMb = 2048;
    const result = run(onHost(project, host), 'docker stats --no-stream');
    expect(result.output).toMatch(/production-api-1\s+.*256\.0MiB \/ 512\.0MiB/);
    expect(result.output).toMatch(/production-postgres-1\s+.*200\.0MiB \/ 2\.00GiB/);
  });

  it('adds up to what free reports as used', () => {
    const { project, host } = webLab();
    const ctx = onHost(project, host);
    const stats = run(ctx, 'docker stats --no-stream');
    const usedByContainers = stats.output
      .split('\n')
      .slice(1)
      .reduce((sum, line) => {
        const match = /(\d+(?:\.\d+)?)MiB \//.exec(line);
        return sum + Number(match?.[1] ?? 0);
      }, 0);
    const mem = rowStarting(run(ctx, 'free -m'), 'Mem:');
    expect(Number(mem[2])).toBe(300 + usedByContainers);
  });
});

describe('docker inspect', () => {
  it('prints State, HostConfig.Memory, LogConfig, LogPath and Mounts', () => {
    const { project, host } = oomLab();
    const [document] = JSON.parse(
      run(onHost(project, host), 'docker inspect production-api-1').output,
    ) as Record<string, unknown>[];
    expect(document?.['State']).toMatchObject({
      Status: 'restarting',
      Running: true,
      Restarting: true,
      OOMKilled: true,
      ExitCode: 137,
    });
    expect(document?.['HostConfig']).toMatchObject({
      Memory: 256 * 1024 * 1024,
      LogConfig: { Type: 'json-file', Config: {} },
    });
    expect(document?.['LogPath']).toMatch(
      /^\/var\/lib\/docker\/containers\/([0-9a-f]{64})\/\1-json\.log$/,
    );
    const postgres = JSON.parse(
      run(onHost(project, host), 'docker inspect postgres').output,
    ) as Record<string, unknown>[];
    expect(postgres[0]?.['Mounts']).toEqual([
      expect.objectContaining({ Type: 'volume', Destination: '/var/lib/postgresql/data' }),
    ]);
    expect(postgres[0]?.['HostConfig']).toMatchObject({ Memory: 0 });
  });

  it('supports --format paths and json', () => {
    const { project, host } = oomLab();
    const ctx = onHost(project, host);
    expect(run(ctx, "docker inspect api --format '{{.State.OOMKilled}}'").output).toBe('true');
    expect(run(ctx, "docker inspect api --format '{{.State.ExitCode}}'").output).toBe('137');
    expect(run(ctx, "docker inspect api -f '{{.HostConfig.Memory}}'").output).toBe('268435456');
    expect(run(ctx, "docker inspect postgres --format '{{.State.OOMKilled}}'").output).toBe(
      'false',
    );
    expect(run(ctx, "docker inspect api --format '{{json .HostConfig.LogConfig}}'").output).toBe(
      '{"Type":"json-file","Config":{}}',
    );
    expect(
      JSON.parse(run(ctx, "docker inspect api --format '{{json .State}}'").output),
    ).toMatchObject({ Status: 'restarting' });
    expect(run(ctx, "docker inspect api --format '{{.LogPath}}'").output).toMatch(
      /^\/var\/lib\/docker\/containers\/[0-9a-f]{64}\/[0-9a-f]{64}-json\.log$/,
    );
  });

  it('shows the rotation in LogConfig and fails on an unknown path or container', () => {
    const { project, host } = webLab();
    appOf(project).logging = { maxSizeMb: 10, maxFiles: 3 };
    const ctx = onHost(project, host);
    expect(run(ctx, "docker inspect api --format '{{json .HostConfig.LogConfig}}'").output).toBe(
      '{"Type":"json-file","Config":{"max-size":"10m","max-file":"3"}}',
    );
    expect(run(ctx, "docker inspect api --format '{{.State.Nope}}'").failure).not.toBeNull();
    expect(run(ctx, 'docker inspect nope').output).toContain('No such object: nope');
  });
});

describe('free', () => {
  it('reports the model: system plus live containers, no swap', () => {
    const { project, host } = webLab();
    host.size.memoryMb = 2048;
    const result = run(onHost(project, host), 'free -m');
    expect(result.output.split('\n')[0]).toMatch(
      /^\s*total\s+used\s+free\s+shared\s+buff\/cache\s+available$/,
    );
    const mem = rowStarting(result, 'Mem:').slice(1).map(Number);
    // 300 system + 256 api + 200 postgres + 40 caddy.
    expect(mem).toEqual([2048, 796, expect.any(Number), 1, expect.any(Number), expect.any(Number)]);
    const [total = 0, used = 0, spare = 0, , cache = 0, available = 0] = mem;
    expect(used + spare + cache).toBe(total);
    expect(available).toBe(spare + cache);
    expect(rowStarting(result, 'Swap:')).toEqual(['Swap:', '0', '0', '0']);
  });

  it('does not count a killed container', () => {
    const { project, host } = oomLab();
    // 300 + 200 + 40: the dead api holds no memory.
    expect(rowStarting(run(onHost(project, host), 'free -m'), 'Mem:')[2]).toBe('540');
  });

  it('needs a server', () => {
    const { project } = webLab();
    expect(run(laptop(project), 'free -m').failure).not.toBeNull();
  });
});

describe('dmesg', () => {
  it('prints the cgroup kill line for a container over its limit', () => {
    const { project, host } = oomLab();
    const { output } = run(onHost(project, host), 'dmesg');
    expect(output.split('\n')).toHaveLength(1);
    expect(output).toMatch(
      /^\[\s*\d+\.\d{6}\] Memory cgroup out of memory: Killed process \d+ \(node\) total-vm:\d+kB, anon-rss:262144kB, file-rss:0kB, shmem-rss:0kB, UID:0 pgtables:\d+kB oom_score_adj:0$/,
    );
  });

  it('prints a host kill once the limit is raised past what the server has', () => {
    const { project, host } = oomLab(700);
    const { output } = run(onHost(project, host), 'sudo dmesg -T');
    expect(output).toMatch(
      /^\[\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d 2026\] Out of memory: Killed process \d+ \(node\) total-vm:\d+kB, anon-rss:614400kB/,
    );
  });

  it('is empty without an OOM', () => {
    const { project, host } = webLab();
    expect(run(onHost(project, host), 'dmesg').output).toBe('');
  });
});

describe('df, du and docker system df', () => {
  it('df -h shows the root disk by the model with a few tmpfs rows', () => {
    const { project, host } = diskLab();
    const result = run(onHost(project, host), 'df -h');
    expect(result.output.split('\n')[0]).toMatch(
      /^Filesystem\s+Size\s+Used\s+Avail\s+Use%\s+Mounted on$/,
    );
    expect(rowStarting(result, '/dev/sda1')).toEqual(['/dev/sda1', '40G', '40G', '0', '100%', '/']);
    expect(result.output).toMatch(/\ntmpfs\s+.*\/dev\/shm/);
  });

  it('du of the container logs matches df: the biggest log is the api one', () => {
    const { project, host } = diskLab();
    const ctx = onHost(project, host);
    const logs = run(ctx, 'du -sh /var/lib/docker/containers/*').output.split('\n');
    expect(logs).toHaveLength(3);
    const sizes = logs.map((line) => words(line)[0]);
    expect(sizes).toContain('36G');
    expect(words(run(ctx, 'du -sh /var/lib/docker').output)[0]).toMatch(/^\d+G$/);
    const children = run(ctx, 'du -sh /var/lib/docker/*').output;
    expect(children).toMatch(/containers\n/);
    for (const name of ['containers', 'image', 'overlay2', 'volumes']) {
      expect(children).toContain(`/var/lib/docker/${name}`);
    }
  });

  it('adds up: df used is the system plus docker plus backups, as hostDisk says', () => {
    const { project, host } = webLab();
    const postgres = project.graph.nodes.find((node) => node.name === 'postgres');
    if (postgres?.kind !== 'database') throw new Error('postgres expected');
    postgres.backup = { schedule: 'daily', destination: 'host-directory', retentionDays: 7 };
    const ctx = onHost(project, host);
    const gb = (text: string): number => {
      const match = /^([\d.]+)([KMG])$/.exec(text);
      const value = Number(match?.[1] ?? 0);
      return match?.[2] === 'G' ? value : match?.[2] === 'M' ? value / 1024 : value / 1024 / 1024;
    };
    const docker = gb(words(run(ctx, 'du -sh /var/lib/docker').output)[0] ?? '');
    const backups = gb(words(run(ctx, 'du -sh /var/backups').output)[0] ?? '');
    const used = gb(rowStarting(run(ctx, 'df -h'), '/dev/sda1')[2] ?? '');
    // du rounds up to a tenth, df to a tenth: allow one unit of each.
    expect(used).toBeCloseTo(5 + docker + backups, 0);
    expect(Math.abs(hostDisk(project.graph, host).usedGb - used)).toBeLessThan(0.6);
    expect(run(ctx, 'du -sh /var/backups/*').output).toMatch(
      /^[\d.]+[KMG]\t\/var\/backups\/production-postgres$/,
    );
  });

  it('du reports several paths and fails on an unknown one', () => {
    const { project, host } = webLab();
    const ctx = onHost(project, host);
    const two = run(ctx, 'du -sh /var/backups /var/lib/docker/volumes');
    expect(two.failure).toBeNull();
    expect(two.output.split('\n')).toHaveLength(2);
    const missing = run(ctx, 'du -sh /nope');
    expect(missing.failure).not.toBeNull();
    expect(missing.output).toContain("du: cannot access '/nope': No such file or directory");
  });

  it('docker system df leaves out the json-file logs and says so', () => {
    const { project, host } = diskLab();
    const result = run(onHost(project, host), 'docker system df');
    const [header] = result.output.split('\n');
    expect(header).toMatch(/^TYPE\s+TOTAL\s+ACTIVE\s+SIZE\s+RECLAIMABLE$/);
    for (const type of ['Images', 'Containers', 'Local Volumes', 'Build Cache']) {
      expect(result.output).toMatch(new RegExp(`\\n${type}\\s`));
    }
    const volumes = rowStarting(result, 'Local');
    expect(volumes).toContain('10GB');
    expect(result.output).toContain('# note:');
    expect(result.output).toContain('/var/lib/docker/containers/<id>/<id>-json.log');
    expect(result.output).toContain('du');
  });
});

describe('docker volume ls', () => {
  it('lists the compose names, plus the backup volume', () => {
    const { project, host } = webLab();
    const postgres = project.graph.nodes.find((node) => node.name === 'postgres');
    if (postgres?.kind !== 'database') throw new Error('postgres expected');
    const ctx = onHost(project, host);
    const before = run(ctx, 'docker volume ls');
    expect(before.output.split('\n')[0]).toMatch(/^DRIVER\s+VOLUME NAME$/);
    expect(before.output).toMatch(/local\s+production_postgres-data/);
    postgres.backup = { schedule: 'daily', destination: 'named-volume', retentionDays: 7 };
    expect(run(ctx, 'docker volume ls').output).toMatch(/local\s+production_postgres-backups/);
  });
});

describe('docker logs of a restarting container', () => {
  it('cycles through the start lines, the engine error and the start lines again', () => {
    const { project, host } = diskLab();
    const lines = run(onHost(project, host), 'docker logs postgres').output.split('\n');
    const panics = lines.filter((line) => line.includes(' UTC [1] PANIC:'));
    expect(panics).toHaveLength(3);
    expect(panics[0]).toMatch(
      /could not write to file "pg_wal\/xlogtemp\.\d+": No space left on device/,
    );
    const firstPanic = lines.indexOf(panics[0] ?? '');
    expect(lines[firstPanic - 1]).toContain('database system is ready to accept connections');
    expect(lines[firstPanic + 1]).toContain('starting PostgreSQL');
  });

  it('shows only the start of an OOM-killed app, again and again', () => {
    const { project, host } = oomLab();
    const lines = run(onHost(project, host), 'docker logs api').output.split('\n');
    expect(lines.filter((line) => line.startsWith('listening on'))).toHaveLength(3);
    expect(lines.some((line) => line.includes('OOM'))).toBe(false);
  });
});

describe('kubectl for an OOM pod', () => {
  function oomCluster() {
    const lab = kubernetesLab();
    const api = appOf(lab.project);
    api.performance.peakMemoryMb = api.resources.memoryMb + 100;
    return lab;
  }

  it('get pods shows CrashLoopBackOff with restarts', () => {
    const { project, host } = oomCluster();
    const result = run(onHost(project, host), 'kubectl get pods -n production');
    const api = result.output.split('\n').filter((line) => line.startsWith('api-'));
    expect(api).toHaveLength(2);
    for (const line of api) {
      const cells = words(line);
      expect(cells[1]).toBe('0/1');
      expect(cells[2]).toBe('CrashLoopBackOff');
      expect(Number(cells[3])).toBeGreaterThan(0);
    }
    expect(result.output).toMatch(/\npostgres-0\s+1\/1\s+Running\s+0/);
  });

  it('describe pod shows the OOMKilled last state', () => {
    const { project, host } = oomCluster();
    const result = run(onHost(project, host), 'kubectl describe pod api -n production');
    expect(result.output).toContain('Last State:     Terminated');
    expect(result.output).toContain('Reason:       OOMKilled');
    expect(result.output).toContain('Exit Code:    137');
    expect(result.output).toContain('memory:  512Mi');
  });

  it('describe pod of a healthy pod has no Last State', () => {
    const { project, host } = kubernetesLab();
    const result = run(onHost(project, host), 'kubectl describe pod postgres-0 -n production');
    expect(result.failure).toBeNull();
    expect(result.output).toContain('State:          Running');
    expect(result.output).not.toContain('Last State');
  });

  it('describe pod of an unknown pod fails', () => {
    const { project, host } = kubernetesLab();
    expect(
      run(onHost(project, host), 'kubectl describe pod nope -n production').failure,
    ).not.toBeNull();
  });
});

describe('dmesg on a cluster and the model numbers', () => {
  it("shares one model with the engine: killed containers in dmesg are the engine's", () => {
    const { project, host } = oomLab(700);
    const killed = hostMemory(project.graph, host).containers.filter((c) => c.killedBy !== null);
    expect(run(onHost(project, host), 'dmesg').output.split('\n')).toHaveLength(killed.length);
  });
});

describe('help', () => {
  it('lists the new commands', () => {
    const { project } = webLab();
    const { output } = run(laptop(project), 'help');
    for (const word of [
      'docker stats',
      'docker inspect',
      'free -m',
      'dmesg',
      'df -h',
      'du -sh',
      'docker system df',
      'docker volume ls',
    ]) {
      expect(output).toContain(word);
    }
  });
});

describe('partial host OOM', () => {
  function partialLab() {
    const lab = webLab();
    lab.host.size.memoryMb = 1500;
    const api = appOf(lab.project);
    api.replicas = 2;
    api.resources.memoryMb = 700;
    api.performance.peakMemoryMb = 700;
    return lab;
  }

  it('docker inspect reports OOMKilled per container', () => {
    const { project, host } = partialLab();
    const ctx = onHost(project, host);
    const flag = (name: string): string =>
      run(
        ctx,
        `docker inspect ${name} --format '{{.State.OOMKilled}} {{.State.ExitCode}} {{.State.Status}}'`,
      ).output;
    expect(flag('production-api-1')).toBe('true 137 restarting');
    expect(flag('production-api-2')).toBe('false 0 running');
  });
});

describe('backup sidecars and volumes', () => {
  function backedUp(destination: 'named-volume' | 'host-directory' | 'object-storage') {
    const lab = webLab();
    const postgres = lab.project.graph.nodes.find((node) => node.name === 'postgres');
    if (postgres?.kind !== 'database') throw new Error('postgres expected');
    postgres.backup = { schedule: 'daily', destination, retentionDays: 7 };
    return onHost(lab.project, lab.host);
  }

  it('lists the sidecars in docker ps, docker compose ps and docker stats', () => {
    const ctx = backedUp('object-storage');
    for (const command of ['docker ps', 'docker compose ps']) {
      const { output } = run(ctx, command);
      expect(output).toContain('prodrigestivill/postgres-backup-local:17');
      expect(output).toContain('production-postgres-backup-1');
      expect(output).toContain('rclone/rclone:1');
      expect(output).toContain('production-postgres-offsite-1');
    }
    const stats = run(ctx, 'docker stats --no-stream').output;
    expect(stats).toContain('production-postgres-backup-1');
    expect(stats).toContain('production-postgres-offsite-1');
    expect(run(ctx, 'docker stats --no-stream postgres-offsite').output).toContain('MiB');
  });

  it('counts the sidecars in the host memory', () => {
    const lab = webLab();
    const before = hostMemory(lab.project.graph, lab.host).usedMb;
    const postgres = lab.project.graph.nodes.find((node) => node.name === 'postgres');
    if (postgres?.kind !== 'database') throw new Error('postgres expected');
    postgres.backup = { schedule: 'daily', destination: 'object-storage', retentionDays: 7 };
    expect(hostMemory(lab.project.graph, lab.host).usedMb - before).toBe(50);
  });

  it('shows the backups volume only where compose declares one', () => {
    expect(run(backedUp('named-volume'), 'docker volume ls').output).toContain(
      'production_postgres-backups',
    );
    expect(run(backedUp('object-storage'), 'docker volume ls').output).toContain(
      'production_postgres-backups',
    );
    expect(run(backedUp('host-directory'), 'docker volume ls').output).not.toContain(
      'postgres-backups',
    );
  });

  it('docker system df counts every volume docker volume ls lists', () => {
    const ctx = backedUp('named-volume');
    const listed = run(ctx, 'docker volume ls').output.split('\n').length - 1;
    const row = rowStarting(run(ctx, 'docker system df'), 'Local');
    expect(row.slice(2, 4)).toEqual([String(listed), String(listed)]);
  });

  it('du accepts the LogPath docker inspect prints, with the size of the directory', () => {
    const { project, host } = diskLab();
    const ctx = onHost(project, host);
    const path = run(ctx, "docker inspect api --format '{{.LogPath}}'").output;
    const directory = path.slice(0, path.lastIndexOf('/'));
    const file = run(ctx, `du -sh ${path}`);
    expect(file.failure).toBeNull();
    expect(words(file.output)[0]).toBe(words(run(ctx, `du -sh ${directory}`).output)[0]);
  });
});
