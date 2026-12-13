import { curl } from './curl';
import { dig, nslookup } from './dns';
import { cat, docker, ipAddr, ss, ufw } from './host';
import { iptables } from './iptables';
import { kubectl } from './kubectl';
import { df, dmesg, du, free } from './resourceCommands';
import { nc, ping } from './net';
import { parseLine } from './parse';
import { currentHost, failure, output, type TerminalContext, type TerminalResult } from './types';

export const HELP = [
  'Commands (they answer from the same model as the Trace panel and the Config view):',
  '  curl [-v] [-I] [-s] [-L] <url>     HTTP(S) request; -v shows the steps, HTTP responses always print their status line',
  '  dig <name> [A|AAAA|CNAME|TXT] [+short]   and   nslookup <name>',
  '  ping [-c N] <host|ip>              ICMP: the model has no ICMP rules, so a ping is answered whenever the address exists',
  '  nc -zv <host> <port>               TCP check, traced like any connection',
  '  ss -tlnp                           what the server listens on (sshd, published Docker ports)',
  '  docker ps [-a] | docker logs [--tail N] <name> | docker network ls | docker volume ls | docker compose ps',
  '  docker stats --no-stream           memory and CPU per container; a restarting one shows 0B / 0B',
  "  docker inspect [--format '{{.State.OOMKilled}}'] <name>   state, memory limit, log config and mounts as JSON",
  '  docker system df                   images, containers and volumes (not the json-file logs: use du for those)',
  '  free -m | dmesg [-T] | df -h       server memory, kernel OOM kills and disk',
  '  du -sh <path>...                   sizes under /var/lib/docker/* and /var/backups/*, e.g. du -sh /var/lib/docker/containers/*',
  '  kubectl get pods,svc,ingress -n <environment> | kubectl describe networkpolicy|pod | kubectl logs <pod|deploy/name> -n <environment>   (clusters)',
  '  ufw status verbose                 host firewall',
  '  iptables -S [CHAIN] | iptables -t nat -S   the rules Docker and ufw really install (sudo is accepted)',
  '  cat docker-compose.yml | cat /etc/caddy/Caddyfile   generated configs of this server',
  '  ip addr                            interfaces',
  '  help, clear',
  'Pick where you are with the host list: "my laptop" or one of your servers. One command per line, no pipes.',
].join('\n');

function dispatch(ctx: TerminalContext, name: string, args: string[]): TerminalResult | null {
  switch (name) {
    case 'help':
      return output(HELP);
    case 'curl':
      return curl(ctx, args);
    case 'dig':
      return dig(ctx, args);
    case 'nslookup':
      return nslookup(ctx, args);
    case 'ping':
      return ping(ctx, args);
    case 'nc':
      return nc(ctx, args);
    case 'ss':
      return ss(ctx, args);
    case 'docker':
      return docker(ctx, args);
    case 'docker-compose':
      return docker(ctx, ['compose', ...args]);
    case 'kubectl':
      return kubectl(ctx, args);
    case 'sudo':
      return args[0] === undefined
        ? failure(
            'usage: sudo <command>',
            'sudo only passes the command on here; there are no permissions to raise.',
          )
        : (dispatch(ctx, args[0], args.slice(1)) ??
            failure(
              `sudo: ${args[0]}: command not found`,
              'This is a simulated shell with a fixed set of commands. Type help to see them.',
            ));
    case 'iptables':
      return iptables(ctx, args);
    case 'free':
      return free(ctx, args);
    case 'dmesg':
      return dmesg(ctx, args);
    case 'df':
      return df(ctx);
    case 'du':
      return du(ctx, args);
    case 'ufw':
      return ufw(ctx, args);
    case 'cat':
      return cat(ctx, args);
    case 'ip':
      return args[0] === 'addr' || args[0] === 'a' || args[0] === 'address'
        ? ipAddr(ctx)
        : failure(
            'Usage: ip addr',
            'Only ip addr is answered here: it lists the interfaces and the addresses the model gives this machine.',
          );
    case 'hostname':
      return output(currentHost(ctx)?.name ?? 'laptop');
    default:
      return null;
  }
}

/** Runs one line the way the host's shell would: output is plain text, failures end in `# why:`. */
export function runCommand(ctx: TerminalContext, line: string): TerminalResult {
  const parsed = parseLine(line);
  if (parsed.kind === 'empty') return output('');
  if (parsed.kind === 'unsupported') {
    return failure(
      'bash: syntax not supported',
      `This terminal runs one simple command per line: ${parsed.reason}.`,
    );
  }
  if (parsed.name === 'clear') return { output: '', failure: null, clear: true };
  return (
    dispatch(ctx, parsed.name, parsed.args) ??
    failure(
      `bash: ${parsed.name}: command not found`,
      `This is a simulated shell with a fixed set of commands. Type help to see them.`,
    )
  );
}
